import { type Mutant } from "../checks/mutate.js";
import { type Case } from "../checks/test.js";
import { toInput } from "../fixtures/file.js";
import { evaluate } from "../rules/evaluate.js";
import { type RulesFile } from "../rules/schemas.js";
import { type Proposal } from "./proposals.js";

const FIGURES: Record<string, string> = { "{percent}": "7.5%", "{money}": "$250,000", "{number}": "12", "{year}": "2025" };

/** The phrase as someone might write it. */
const example = (phrase: string): string =>
  phrase
    .split(/\s+/)
    .map((w) => FIGURES[w] ?? (w === "..." ? "the" : w.replace(/\*$/, "")))
    .join(" ");

/**
 * For a phrase that no fixture needs, looks for a fixture that would need it: an existing text with the phrase added, on which the
 * rule with the phrase and the rule without it disagree. The expected answer is today's, which is why a person must confirm it.
 */
export function proposeFromGaps(rules: RulesFile, survivors: Mutant[], all: Case[]): Proposal[] {
  return survivors.flatMap((mutant): Proposal[] => {
    const rule = rules.rules[mutant.rule];
    if (mutant.phrase === undefined || !rule) return [];
    const added = example(mutant.phrase);
    const bases = [{ text: "", fields: {} }, ...all.map((c) => c.fixture)];
    for (const base of bases) {
      // Inside the last sentence first, so that a rule about one sentence can see both parts.
      for (const text of base.text === ""
        ? [`${added}.`]
        : [`${base.text.trim().replace(/[.!?]$/, "")}, ${added}.`, `${base.text.trim()} ${added}.`]) {
        const input = toInput({ name: "x", text, fields: base.fields });
        if (evaluate(rule, input).fires === evaluate(mutant.mutated, input).fires) continue;
        const expect = Object.entries(rules.rules)
          .filter(([, r]) => evaluate(r, input).fires)
          .map(([id]) => id);
        const name = `${mutant.rule}: "${added}"`;
        return [{ name, text, fields: base.fields, expect, why: `No fixture notices the rule ${mutant.change}.`, by: "gaps" }];
      }
    }
    return [];
  });
}
