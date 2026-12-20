import { type Fixture, toInput } from "../fixtures/file.js";
import { type Input, evaluate, quote } from "../rules/evaluate.js";
import { type RulesFile } from "../rules/schemas.js";

export interface Mistake {
  rule: string;
  kind: "missed" | "false alarm";
  /** The words that set the rule off. */
  words: string[];
}
export interface FixtureResult {
  fixture: string;
  mistakes: Mistake[];
}
export interface Gap {
  rule: string;
  message: string;
}
export interface TestReport {
  fixtures: FixtureResult[];
  /** Rules whose fixtures can't show that they work. */
  gaps: Gap[];
  rules: number;
}

export interface Case {
  fixture: Fixture;
  input: Input;
}
export const cases = (fixtures: Fixture[]): Case[] => fixtures.map((fixture) => ({ fixture, input: toInput(fixture) }));

export function test(rules: RulesFile, all: Case[]): TestReport {
  const fired = new Set<string>();
  const silent = new Set<string>();
  const fixtures = all.map(({ fixture, input }): FixtureResult => {
    const mistakes: Mistake[] = [];
    for (const [id, rule] of Object.entries(rules.rules)) {
      const verdict = evaluate(rule, input);
      if (verdict.applies) (verdict.fires ? fired : silent).add(id);
      if (verdict.fires === fixture.expect.includes(id)) continue;
      mistakes.push({ rule: id, kind: verdict.fires ? "false alarm" : "missed", words: quote(input.document, verdict.excerpts) });
    }
    return { fixture: fixture.name, mistakes };
  });
  const gaps = Object.entries(rules.rules).flatMap(([rule, r]): Gap[] => [
    ...(fired.has(rule) ? [] : [{ rule, message: "no fixture sets it off" }]),
    // A rule without `when` applies to everything, so being silent somewhere says little; mutation testing covers those.
    ...(silent.has(rule) || !r.when ? [] : [{ rule, message: "no fixture shows a text it looks at and accepts" }]),
  ]);
  return { fixtures, gaps, rules: Object.keys(rules.rules).length };
}
