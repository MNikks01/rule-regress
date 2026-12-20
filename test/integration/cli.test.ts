import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo } from "node:net";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const CLI = resolve("dist/cli.js");
let dir: string;
const env = { PATH: process.env.PATH };
const run = (args: string[], extra: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: { ...env, ...extra } });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
/** Like run, without blocking this process, which serves the stand-in for Claude. */
const runAsync = (args: string[], extra: Record<string, string>) =>
  new Promise<{ code: number | null; out: string; err: string }>((done) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd: dir, env: { ...env, ...extra } });
    let [out, err] = ["", ""];
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => done({ code, out, err }));
  });
const edit = (file: string, from: string, to: string) => {
  const text = readFileSync(join(dir, file), "utf8");
  expect(text).toContain(from);
  writeFileSync(join(dir, file), text.replace(from, to));
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rule-regress-"));
  cpSync("examples/fund-marketing", dir, { recursive: true });
});

describe("the sample policy", () => {
  it("passes its own fixtures", () => {
    const r = run(["test", "--json", "r.json", "--junit", "r.xml"], { GITHUB_STEP_SUMMARY: join(dir, "s.md") });
    expect(r.code).toBe(0);
    expect(r.out).toContain("PASS  59 of 59 fixtures passed, against 6 rules");
    expect(JSON.parse(readFileSync(join(dir, "r.json"), "utf8")).ok).toBe(true);
    expect(readFileSync(join(dir, "r.xml"), "utf8")).toContain('failures="0"');
    expect(readFileSync(join(dir, "s.md"), "utf8")).toContain("test: passed");
  });
  it("fails when a rule loses an exception, and quotes the words", () => {
    edit("rules.yml", "not guarante*, ", "");
    const r = run(["test"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain('✗ Usual disclaimer about guarantees\n    false alarm no-promised-returns: "guaranteed"');
  });
  it("notices most broken rules, and fails when asked for more", () => {
    expect(run(["mutate"]).code).toBe(0);
    const strict = run(["mutate", "--min-caught", "100"]);
    expect(strict.code).toBe(1);
    expect(strict.out).toMatch(/^! \S+ {2}\w+: without/m);
  });
  it("won't judge fixtures that fail", () => {
    edit("fixtures.yml", "expect: [no-promised-returns]", "expect: []");
    expect(run(["mutate"])).toMatchObject({ code: 2, err: "Make the tests pass before running mutate\n" });
  });
});

describe("diff", () => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  beforeEach(() => {
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "first");
    edit("rules.yml", "risk-free, ", "");
    writeFileSync(join(dir, "past.yml"), "- name: 2024 letter\n  text: A risk-free choice.\n- name: 2025 letter\n  text: Hello.\n");
  });
  it("compares with a commit, on the fixtures and on past documents", () => {
    const r = run(["diff", "HEAD", "--corpus", "past.yml"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('- now silent no-promised-returns  2024 letter: "risk-free"');
    expect(r.out).toContain("2 verdicts changed in 61 documents");
    expect(run(["diff", "HEAD", "--fail-on-change"]).code).toBe(1);
  });
  it("works from a folder inside the repository", () => {
    const r = spawnSync(process.execPath, [CLI, "diff", "HEAD", "-d", dir], { cwd: tmpdir(), encoding: "utf8", env });
    expect(r.stdout).toContain("1 verdict changed");
  });
  it.each(["nope", "--output=x", "HEAD:rules.yml"])("refuses %s as a commit", (ref) => {
    const r = run(["diff", "--", ref]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Could not read rules.yml");
  });
});

describe("score", () => {
  it("fails on a new mistake and lets an old one pass", () => {
    const names = [...readFileSync(join(dir, "fixtures.yml"), "utf8").matchAll(/- name: (.+)\n[^]*?expect: \[(.*)\]/g)];
    const right = Object.fromEntries(names.map((m) => [m[1] ?? "", (m[2] ?? "").split(", ").filter(Boolean)]));
    const write = (f: string, v: object) => writeFileSync(join(dir, f), JSON.stringify(v));
    write("right.json", right);
    write("old.json", { ...right, "Never lose": [] });
    write("new.json", { ...right, "Never lose": [], "Top-rated": [] });
    expect(run(["score", "right.json"]).code).toBe(0);
    expect(run(["score", "old.json"]).code).toBe(1);
    expect(run(["score", "old.json", "--baseline", "old.json"]).code).toBe(0);
    const r = run(["score", "new.json", "--baseline", "old.json"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("✗ new missed rating-date-and-source  Top-rated");
    expect(r.out).toContain("1 newly wrong, 0 fixed");
  });
});

describe("suggest and accept", () => {
  let reply: () => { status: number; body: object };
  let asked = "";
  const server = createServer((req, res) => {
    asked = "";
    req.on("data", (d) => (asked += d));
    req.on("end", () => {
      const { status, body } = reply();
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  let claude: Record<string, string>;
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    claude = { ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  });
  afterAll(() => void server.close());
  const message = (value: unknown, stop_reason = "end_turn") => ({
    status: 200,
    body: {
      id: "m",
      type: "message",
      role: "assistant",
      model: "x",
      stop_reason,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [{ type: "text", text: JSON.stringify(value) }],
    },
  });

  it("works without a key, and nothing counts before it is accepted", () => {
    const before = readFileSync(join(dir, "fixtures.yml"), "utf8");
    const r = run(["suggest"]);
    expect(r.out).toMatch(/^p1 .*\(gaps\)$/m);
    expect(readFileSync(join(dir, "fixtures.yml"), "utf8")).toBe(before);
    expect(run(["accept", "p1"]).out).toContain("1 fixture added");
    expect(run(["test"]).out).toContain("PASS  60 of 60");
    expect(run(["accept", "p1"])).toMatchObject({ code: 2 });
    expect(run(["suggest"]).out).toContain("Nothing new to propose.");
  });
  it("asks Claude, keeps what fits, and shows where the rules disagree", async () => {
    const good = {
      name: "Promise in other words",
      text: "Your money can only grow.",
      fields: [{ name: "audience", value: "retail" }],
      expect: ["no-promised-returns"],
      why: "No listed phrase is used.",
    };
    reply = () => message({ fixtures: [good, { ...good, name: "Unknown rule", text: "x", expect: ["made-up"] }] });
    const r = await runAsync(["suggest"], claude);
    expect(r.code).toBe(0);
    expect(r.out).toContain("(claude)");
    expect(r.out).toContain("today's rules disagree on no-promised-returns");
    expect(r.out).toContain("1 proposal written");
    expect(asked).toContain("Gross return alone");
    expect(asked).not.toContain("delivered a gross return of 12.4%");
    // An accepted disagreement is a failing test until someone fixes the rule.
    expect(run(["accept", "p1"]).code).toBe(0);
    expect(run(["test"])).toMatchObject({ code: 1 });
  });
  it.each([
    ["an error", () => ({ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "no" } } })],
    ["a reply that was cut off", () => message({ fixtures: [] }, "max_tokens")],
    ["a refusal", () => message({ fixtures: [] }, "refusal")],
  ])("falls back on %s", async (_, answer) => {
    reply = answer;
    const r = await runAsync(["suggest"], claude);
    expect(r.code).toBe(0);
    expect(r.err).toContain("Claude did not answer");
    expect(r.out).toContain("(gaps)");
  });
  it("gives up when Claude is silent for too long", async () => {
    const silent = createServer(() => undefined);
    await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const r = await runAsync(["suggest"], { ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: url, RUN_TIMEOUT_MS: "1500" });
    silent.closeAllConnections();
    silent.close();
    expect(r).toMatchObject({ code: 2, err: "Gave up after RUN_TIMEOUT_MS (1500 ms).\n" });
  });
});

describe("bad input exits 2 and says why", () => {
  it.each([
    [["nope"], "Unknown command nope"],
    [["test", "extra"], "Unexpected argument extra"],
    [["diff"], "diff needs one argument"],
    [["test", "--wat"], "See rule-regress --help"],
    [["test", "-d", "missing"], "Could not read missing/rules.yml"],
    [["mutate", "--min-caught", "lots"], "--min-caught must be"],
    [["accept", "p1"], "Run rule-regress suggest first"],
    [["score", "missing.json"], "Could not read missing.json"],
  ])("%j", (args, message) => {
    const r = run(args);
    expect(r.code).toBe(2);
    expect(r.err).toContain(message);
  });
  it("names the place of a mistake in the files", () => {
    edit("rules.yml", "forbid:", "forbids:");
    expect(run(["test"]).err).toContain(`at rules["no-promised-returns"]`);
  });
  it("refuses a fixture that names an unknown rule", () => {
    edit("fixtures.yml", "expect: [no-promised-returns]", "expect: [no-promises]");
    expect(run(["test"]).err).toContain("there is no rule no-promises");
  });
  it("refuses a bad setting", () => expect(run(["test"], { RUN_TIMEOUT_MS: "soon" }).err).toContain("Invalid configuration"));
  it("prints help", () => expect(run(["--help"])).toMatchObject({ code: 0 }));
});
