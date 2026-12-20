import { describe, expect, it } from "vitest";
import { evaluate, quote } from "../../src/modules/rules/evaluate.js";
import { parsePhrase } from "../../src/modules/rules/phrase.js";
import { type Condition, RulesFile } from "../../src/modules/rules/schemas.js";
import { normalize, readDocument, tokenize } from "../../src/modules/rules/text.js";

const fires = (forbid: Condition, text: string, fields = {}) =>
  evaluate({ says: "x", forbid }, { document: readDocument(text), fields }).fires;
const says = (phrase: string, text: string) => fires({ mentions: [phrase] }, text);

describe("reading a text", () => {
  it.each([
    ["12.4%", "percent"],
    ["12 percent", "percent"],
    ["$1,200.50", "money"],
    ["₹2,50,000", "money"],
    ["500 dollars", "money"],
    ["2025", "year"],
    ["1,250", "number"],
    ["3000", "number"],
    ["percentile", "word"],
  ])("reads %s as %s", (text, kind) => expect(tokenize(text).map((t) => t.kind)).toEqual([kind]));

  it("sees through the ways to type the same thing", () => {
    expect(says("risk free", "RISK-FREE")).toBe(true);
    expect(says("can't lose", "You can’t lose")).toBe(true);
    expect(says("guaranteed", "gua\u200branteed")).toBe(true);
    expect(says("guaranteed", "ｇｕａｒａｎｔｅｅｄ")).toBe(true);
    expect(says("guaranteed return", "a guaranteed\nreturn")).toBe(true);
    expect(says("guaranteed return", "a guaranteed\r\n  return")).toBe(true);
  });
  it("keeps list items and paragraphs apart", () => {
    expect(says("growth income", "- growth\n- income")).toBe(false);
    expect(readDocument("One.\n\nTwo. Three.\n \nFour.").paragraphs.map((p) => p.length)).toEqual([1, 2, 1]);
    expect(readDocument(" \n\n ").paragraphs).toEqual([]);
  });
  it("points at the place in the normalized text", () => {
    const text = "First part.\n\nA guaranteed  8% a year.";
    const document = readDocument(text);
    const verdict = evaluate({ says: "x", forbid: { mentions: ["guaranteed {percent}"] } }, { document, fields: {} });
    expect(quote(document, verdict.excerpts)).toEqual(["guaranteed 8%"]);
    expect(document.text).toBe(normalize(text));
  });
});

describe("phrases", () => {
  it.each([
    ["guarante*", "Guarantees", true],
    ["guarante*", "a warranty", false],
    ["{percent} return", "a 7% return", true],
    ["{percent} return", "a 7 return", false],
    ["{number} funds", "2025 funds", true],
    ["{year}", "in 1850", false],
    ["beat ... market", "beat the market", true],
    ["beat ... market", "beat market", true],
    ["beat ... market", "beat a b c d e market", true],
    ["beat ... market", "beat a b c d e f market", false],
    ["beat ... market", "We beat it. The market fell.", false],
    ["s&p 500", "the S&P 500 index", true],
  ])("%s on %j is %s", (phrase, text, expected) => expect(says(phrase, text)).toBe(expected));

  it.each(["", "!!!", "... lose", "lose ...", "a ... ... b", "{perecnt}", "gu*r", "*lose"])("refuses %j", (p) =>
    expect(parsePhrase(p)).toBeTypeOf("string"),
  );
  it("stays fast on a text made to be slow", () => {
    const phrase = Array.from({ length: 30 }, () => "a").join(" ... ") + " ... b";
    const start = performance.now();
    expect(says(phrase, "a ".repeat(5_000))).toBe(false);
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});

describe("conditions", () => {
  it("skips a match that overlaps an exception, and only that match", () => {
    const c = { mentions: { phrases: ["guaranteed"], except: ["not guaranteed"] } };
    expect(fires(c, "Returns are not guaranteed.")).toBe(false);
    expect(fires(c, "Returns are not guaranteed, but income is guaranteed.")).toBe(true);
  });
  it("needs both halves in one sentence or paragraph when told so", () => {
    const both = { all: [{ mentions: ["gross"] }, { mentions: ["net"] }] };
    const text = "Gross is 2. Net is 1.\n\nMore.";
    expect(fires(both, text)).toBe(true);
    expect(fires({ paragraph: both }, text)).toBe(true);
    expect(fires({ sentence: both }, text)).toBe(false);
  });
  it("combines any, not and fields", () => {
    const c: Condition = { all: [{ field: { audience: ["retail"] } }, { not: { mentions: ["risk"] } }] };
    expect(fires(c, "Buy now", { audience: "retail" })).toBe(true);
    expect(fires(c, "Know the risk", { audience: "retail" })).toBe(false);
    expect(fires(c, "Buy now")).toBe(false);
    expect(fires({ any: [{ mentions: ["a"] }, { mentions: ["b"] }] }, "b")).toBe(true);
  });
  it("says whether a rule applied, and points at what called for the missing part", () => {
    const rule = { says: "x", when: { mentions: ["gross"] }, require: { mentions: ["net"] } };
    const on = (text: string) => evaluate(rule, { document: readDocument(text), fields: {} });
    expect(on("Hello")).toMatchObject({ applies: false, fires: false });
    expect(on("gross and net")).toMatchObject({ applies: true, fires: false });
    expect(on("gross")).toEqual({ applies: true, fires: true, excerpts: [{ start: 0, end: 5 }] });
  });
});

describe("the rules file", () => {
  const file = (rule: object, fields = {}) => RulesFile.safeParse({ version: 1, fields, rules: { r: { says: "x", ...rule } } }).success;
  it("takes a good rule", () => expect(file({ forbid: { mentions: ["a"] } })).toBe(true));
  it.each([
    ["neither forbid nor require", {}],
    ["both", { forbid: { mentions: ["a"] }, require: { mentions: ["b"] } }],
    ["two keys in one condition", { forbid: { mentions: ["a"], not: { mentions: ["b"] } } }],
    ["a misspelled key", { forbid: { mention: ["a"] } }],
    ["an empty list", { forbid: { all: [] } }],
    ["a bad phrase deep inside", { forbid: { not: { any: [{ mentions: ["{foo}"] }] } } }],
    ["a field nobody declared", { forbid: { field: { audience: "retail" } } }],
    ["a field named like an object method", { forbid: { field: { toString: "x" } } }],
  ])("refuses %s", (_, rule) => expect(file(rule)).toBe(false));
  it("refuses a value that the field can not have", () =>
    expect(file({ forbid: { field: { audience: "retial" } } }, { audience: ["retail"] })).toBe(false));
});
