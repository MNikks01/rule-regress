import { z } from "zod";
import { UsageError } from "../../lib/errors.js";
import { type Fixture } from "../fixtures/file.js";
import { type RulesFile } from "../rules/schemas.js";

/** What some other reviewer, a person or a model, found in each fixture: the rules it says are broken. */
export const VerdictsFile = z.record(z.string(), z.array(z.string()));
export type Verdicts = z.infer<typeof VerdictsFile>;

export interface Wrong {
  fixture: string;
  rule: string;
  kind: "missed" | "false alarm";
  /** The baseline had this one right. Undefined without a baseline. */
  isNew?: boolean;
}
export interface ScoreReport {
  perRule: { rule: string; caught: number; missed: number; falseAlarms: number }[];
  wrong: Wrong[];
  /** Wrong in the baseline, right now. */
  fixed: number;
  hasBaseline: boolean;
}

function mistakes(fixtures: Fixture[], verdicts: Verdicts, rules: RulesFile, name: string): Wrong[] {
  const unanswered = fixtures.filter((f) => !Object.hasOwn(verdicts, f.name));
  // Counting a missing answer as "found nothing" would pass a reviewer that crashed.
  if (unanswered.length > 0)
    throw new UsageError(
      `${name} has no answer for ${unanswered.length} of ${fixtures.length} fixtures, for example "${unanswered[0]?.name}"`,
    );
  return fixtures.flatMap((f) => {
    const said = new Set(verdicts[f.name]);
    const unknown = [...said].find((id) => !Object.hasOwn(rules.rules, id));
    if (unknown !== undefined) throw new UsageError(`${name}: "${f.name}" names ${unknown}, which is not a rule`);
    return Object.keys(rules.rules).flatMap((rule): Wrong[] => {
      const expected = f.expect.includes(rule);
      if (said.has(rule) === expected) return [];
      return [{ fixture: f.name, rule, kind: expected ? "missed" : "false alarm" }];
    });
  });
}

export function score(rules: RulesFile, fixtures: Fixture[], verdicts: Verdicts, baseline?: Verdicts): ScoreReport {
  const now = mistakes(fixtures, verdicts, rules, "The verdicts file");
  const key = (w: Wrong) => JSON.stringify([w.fixture, w.rule]);
  const before = baseline && new Set(mistakes(fixtures, baseline, rules, "The baseline").map(key));
  const still = new Set(now.map(key));
  return {
    perRule: Object.keys(rules.rules).map((rule) => {
      const missed = now.filter((w) => w.rule === rule && w.kind === "missed").length;
      return {
        rule,
        caught: fixtures.filter((f) => f.expect.includes(rule)).length - missed,
        missed,
        falseAlarms: now.filter((w) => w.rule === rule && w.kind === "false alarm").length,
      };
    }),
    wrong: now.map((w) => (before ? { ...w, isNew: !before.has(key(w)) } : w)),
    fixed: before ? [...before].filter((k) => !still.has(k)).length : 0,
    hasBaseline: before !== undefined,
  };
}
