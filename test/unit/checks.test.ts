import { describe, expect, it } from "vitest";
import { diff } from "../../src/modules/checks/diff.js";
import { mutate, mutants } from "../../src/modules/checks/mutate.js";
import { score } from "../../src/modules/checks/score.js";
import { cases, test } from "../../src/modules/checks/test.js";
import { type Fixture } from "../../src/modules/fixtures/file.js";
import { junit, summary } from "../../src/modules/report/reports.js";
import { RulesFile } from "../../src/modules/rules/schemas.js";
import { proposeFromGaps } from "../../src/modules/suggest/gaps.js";
import { addToFixtures, disagreements, usable } from "../../src/modules/suggest/proposals.js";

const rules = (r: object): RulesFile => RulesFile.parse({ version: 1, fields: { audience: ["retail", "pro"] }, rules: r });
const fx = (name: string, text: string, expect: string[] = [], fields = {}): Fixture => ({ name, text, expect, fields });
const promise = { says: "x", forbid: { mentions: { phrases: ["guaranteed", "risk-free"], except: ["not guaranteed"] } } };
const net = { says: "x", when: { mentions: ["gross"] }, require: { mentions: ["net"] } };

describe("test", () => {
  it("reports a missed rule, and a rule that fired without being listed", () => {
    const r = test(rules({ promise, net }), cases([fx("a", "Guaranteed."), fx("b", "gross and net", ["net"])]));
    expect(r.fixtures.map((f) => f.mistakes)).toEqual([
      [{ rule: "promise", kind: "false alarm", words: ["Guaranteed"] }],
      [{ rule: "net", kind: "missed", words: [] }],
    ]);
  });
  it("wants to see every rule fire, and every conditional rule accept something", () => {
    const gaps = (f: Fixture[]) => test(rules({ promise, net }), cases(f)).gaps.map((g) => `${g.rule}: ${g.message}`);
    expect(gaps([fx("a", "gross", ["net"])])).toEqual([
      "promise: no fixture sets it off",
      "net: no fixture shows a text it looks at and accepts",
    ]);
    expect(gaps([fx("a", "gross", ["net"]), fx("b", "gross net"), fx("c", "risk-free", ["promise"])])).toEqual([]);
  });
});

describe("mutate", () => {
  it("lists the small changes", () => {
    expect(mutants("promise", promise).map((m) => m.change)).toEqual([
      'forbid: without the phrase "guaranteed"',
      'forbid: without the phrase "risk-free"',
      'forbid: without the exception "not guaranteed"',
    ]);
    const deep = { says: "x", forbid: { sentence: { all: [{ field: { audience: ["retail", "pro"] } }, { not: { mentions: ["a"] } }] } } };
    expect(mutants("deep", deep).map((m) => m.change)).toEqual([
      "forbid: anywhere instead of in one sentence",
      'forbid: without "all: field audience"',
      "forbid: audience without retail",
      "forbid: audience without pro",
      'forbid: without "all: not"',
    ]);
  });
  it("counts a change as caught only when a fixture notices", () => {
    const r = rules({ promise });
    const some = [fx("a", "guaranteed", ["promise"])];
    expect(mutate(r, cases(some))).toMatchObject({ total: 3, caught: 1 });
    expect(mutate(r, cases([...some, fx("b", "risk-free", ["promise"]), fx("c", "not guaranteed")]))).toMatchObject({
      total: 3,
      caught: 3,
    });
  });
  it("leaves the rules as they were", () => {
    const r = rules({ promise, net });
    const before = JSON.stringify(r);
    mutate(r, cases([fx("a", "gross guaranteed")]));
    expect(JSON.stringify(r)).toBe(before);
  });
});

describe("suggest", () => {
  const r = rules({ promise, net });
  const all = cases([fx("a", "guaranteed", ["promise"]), fx("b", "gross", ["net"])]);
  const proposals = proposeFromGaps(r, mutate(r, all).survivors, all);

  it("proposes a text for each phrase nobody tests, and accepting them closes the gap", () => {
    expect(proposals.map((p) => [p.text, p.expect])).toEqual([
      ["risk-free.", ["promise"]],
      ["not guaranteed.", []],
    ]);
    expect(mutate(r, cases([...all.map((c) => c.fixture), ...proposals])).survivors).toEqual([]);
  });
  it("drops proposals that could not be fixtures", () => {
    const p = (o: object) => ({ ...fx("n", "t"), by: "claude" as const, ...o });
    const bad = [
      p({ expect: ["nope"] }),
      p({ fields: { audience: "kids" } }),
      p({ text: "" }),
      p({ name: "a" }),
      p({ text: " guaranteed " }),
    ];
    expect(usable(bad, [fx("a", "guaranteed")], {}, r)).toEqual([]);
    expect(usable([p({}), p({ text: "other" })], [], {}, r)).toHaveLength(1);
  });
  it("points out where a proposal and the rules differ", () =>
    expect(disagreements(fx("x", "You will surely profit. gross", ["promise"]), r)).toEqual(["promise", "net"]));
  it("adds to the file without touching the rest", () => {
    const text = "# mine\n- name: a # keep\n  text: t\n  expect: []\n";
    const after = addToFixtures(text, "f", [{ ...fx("b", "two\nlines"), by: "gaps" }]);
    expect(after.startsWith(text)).toBe(true);
    expect(after).toContain("name: b");
    expect(after).not.toContain("by:");
  });
});

describe("diff", () => {
  it("lists verdicts that changed, also for rules that came or went", () => {
    const after = rules({ net, promise: { says: "x", forbid: { mentions: ["guaranteed"] } } });
    const docs = [fx("a", "not guaranteed"), fx("b", "risk-free"), fx("c", "gross"), fx("d", "hello")];
    const r = diff(rules({ promise }), after, docs);
    expect(r.changes.map((c) => [c.document, c.rule, c.now])).toEqual([
      ["a", "promise", "fires"],
      ["b", "promise", "silent"],
      ["c", "net", "fires"],
    ]);
    expect(r).toMatchObject({ added: ["net"], removed: [], documents: 4 });
  });
});

describe("score", () => {
  const r = rules({ promise, net });
  const fixtures = [fx("a", "guaranteed", ["promise"]), fx("b", "gross", ["net"]), fx("c", "hello")];
  it("counts misses and false alarms for each rule", () => {
    const s = score(r, fixtures, { a: ["promise"], b: [], c: ["promise"] });
    expect(s.perRule).toEqual([
      { rule: "promise", caught: 1, missed: 0, falseAlarms: 1 },
      { rule: "net", caught: 0, missed: 1, falseAlarms: 0 },
    ]);
  });
  it("tells new mistakes from old ones", () => {
    const s = score(r, fixtures, { a: [], b: [], c: [] }, { a: ["promise"], b: [], c: ["net"] });
    expect(s.wrong.map((w) => [w.fixture, w.isNew])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(s.fixed).toBe(1);
  });
  it("does not take a missing answer or an unknown rule for an answer", () => {
    expect(() => score(r, fixtures, { a: ["promise"], b: [] })).toThrow("no answer for 1 of 3");
    expect(() => score(r, fixtures, { a: ["promsie"], b: [], c: [] })).toThrow("not a rule");
  });
});

describe("output", () => {
  const report = test(rules({ promise }), cases([fx('<a> & "b"\u001b[31m', "guaranteed <b>")]));
  it("escapes names in JUnit", () => {
    const x = junit(report);
    expect(x).toContain('name="&lt;a&gt; &amp; &quot;b&quot; [31m"');
    expect(x).toContain('tests="1" failures="1"');
  });
  it("escapes the GitHub summary", () => {
    const s = summary("test", false, "✗ <img src=x> [a](http://b)");
    expect(s).not.toContain("<img");
    expect(s).not.toContain("](");
  });
});
