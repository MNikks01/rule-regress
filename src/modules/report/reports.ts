import { count, md, plain, xml } from "../../lib/text.js";
import { type DiffReport } from "../checks/diff.js";
import { type MutationReport } from "../checks/mutate.js";
import { type ScoreReport } from "../checks/score.js";
import { type TestReport } from "../checks/test.js";

const MAX_WORDS = 3;
const words = (w: string[]): string =>
  w.length === 0
    ? ""
    : `: ${w
        .slice(0, MAX_WORDS)
        .map((x) => `"${plain(x).slice(0, 80)}"`)
        .join(", ")}${w.length > MAX_WORDS ? ", …" : ""}`;
const pad = (s: string, n: number) => s.padEnd(n);

export function testText(r: TestReport, verbose: boolean): string {
  const failed = r.fixtures.filter((f) => f.mistakes.length > 0);
  const lines = r.fixtures
    .filter((f) => verbose || f.mistakes.length > 0)
    .flatMap((f) =>
      f.mistakes.length === 0
        ? [`✓ ${plain(f.fixture)}`]
        : [
            `✗ ${plain(f.fixture)}`,
            ...f.mistakes.map((m) => `    ${m.kind === "missed" ? "missed     " : "false alarm"} ${m.rule}${words(m.words)}`),
          ],
    );
  const gaps = r.gaps.map((g) => `! ${g.rule}: ${g.message}`);
  const total = `${r.fixtures.length - failed.length} of ${count(r.fixtures.length, "fixture")} passed, against ${count(r.rules, "rule")}`;
  return [...lines, ...gaps, `${failed.length > 0 || gaps.length > 0 ? "FAIL" : "PASS"}  ${total}`].join("\n");
}

export const percent = (r: MutationReport): number => (r.total === 0 ? 100 : Math.floor((r.caught / r.total) * 100));

export const mutationText = (r: MutationReport, minimum: number): string =>
  [
    ...r.survivors.map((s) => `! ${s.rule}  ${plain(s.change)}`),
    `${percent(r) < minimum ? "FAIL" : "PASS"}  fixtures noticed ${r.caught} of ${count(r.total, "broken rule")} (${percent(r)}%, at least ${minimum}% wanted)`,
  ].join("\n");

export function diffText(r: DiffReport): string {
  const list = (name: string, ids: string[]) => (ids.length > 0 ? [`${name}: ${ids.join(", ")}`] : []);
  return [
    ...list("New rules", r.added),
    ...list("Removed rules", r.removed),
    ...r.changes.map((c) => `${c.now === "fires" ? "+ now fires " : "- now silent"} ${c.rule}  ${plain(c.document)}${words(c.words)}`),
    r.changes.length === 0
      ? `No verdict changed in ${count(r.documents, "document")}`
      : `${count(r.changes.length, "verdict")} changed in ${count(r.documents, "document")}`,
  ].join("\n");
}

export const scoreOk = (r: ScoreReport): boolean => (r.hasBaseline ? !r.wrong.some((w) => w.isNew) : r.wrong.length === 0);

export function scoreText(r: ScoreReport): string {
  const width = Math.max(4, ...r.perRule.map((p) => p.rule.length));
  const news = r.wrong.filter((w) => w.isNew).length;
  const total = r.perRule.reduce((n, p) => n + p.caught + p.missed, 0);
  const missed = r.wrong.filter((w) => w.kind === "missed").length;
  return [
    `${pad("rule", width)}  caught  missed  false alarms`,
    ...r.perRule.map(
      (p) =>
        `${pad(p.rule, width)}  ${String(p.caught).padStart(6)}  ${String(p.missed).padStart(6)}  ${String(p.falseAlarms).padStart(12)}`,
    ),
    "",
    ...r.wrong.map((w) => `${w.isNew ? "✗ new " : "✗ "}${w.kind} ${w.rule}  ${plain(w.fixture)}`),
    `${scoreOk(r) ? "PASS" : "FAIL"}  caught ${total - missed} of ${count(total, "violation")}, ${count(r.wrong.length - missed, "false alarm")}` +
      (r.hasBaseline ? `; against the baseline: ${news} newly wrong, ${r.fixed} fixed` : ""),
  ].join("\n");
}

/** One test case per fixture, in the JUnit form that CI systems read. */
export function junit(r: TestReport): string {
  const cases = [
    ...r.fixtures.map((f) => ({ name: f.fixture, failure: f.mistakes.map((m) => `${m.kind} ${m.rule}${words(m.words)}`).join("; ") })),
    ...r.gaps.map((g) => ({ name: `coverage of ${g.rule}`, failure: g.message })),
  ];
  const totals = `tests="${cases.length}" failures="${cases.filter((c) => c.failure !== "").length}"`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="rule-regress" ${totals}>`,
    `  <testsuite name="fixtures" ${totals}>`,
    ...cases.map(
      (c) =>
        `    <testcase classname="fixtures" name="${xml(c.name)}"${c.failure === "" ? "/>" : `><failure message="${xml(c.failure)}"/></testcase>`}`,
    ),
    "  </testsuite>",
    "</testsuites>",
    "",
  ].join("\n");
}

/** GitHub cuts a summary off at 1 MB. */
const MAX_LINES = 200;
/** The same text as the terminal, escaped line by line because GitHub renders Markdown and HTML in summaries. */
export function summary(title: string, ok: boolean, text: string): string {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  const shown =
    lines.length > MAX_LINES
      ? [...lines.slice(0, MAX_LINES - 1), `… ${lines.length - MAX_LINES} more in the log`, lines.at(-1) ?? ""]
      : lines;
  return `## rule-regress ${title}: ${ok ? "passed" : "failed"}\n\n${shown.map((l) => `- ${md(l)}`).join("\n")}\n\n`;
}
