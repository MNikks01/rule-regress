import { z } from "zod";
import { UsageError } from "../../lib/errors.js";
import { parseYaml } from "../../lib/yaml.js";
import { type Input } from "../rules/evaluate.js";
import { FieldValue, type RulesFile } from "../rules/schemas.js";
import { readDocument } from "../rules/text.js";

const Name = z.string().trim().min(1).max(200);
export const FixtureShape = z.strictObject({
  name: Name,
  text: z.string().min(1),
  fields: z.record(z.string(), FieldValue).default({}),
  /** Every rule that must fire. A rule that is not listed must stay silent. */
  expect: z.array(z.string()),
  why: z.string().optional(),
});
export type Fixture = z.infer<typeof FixtureShape>;
const CorpusItem = FixtureShape.omit({ expect: true, why: true });
export type CorpusItem = z.infer<typeof CorpusItem>;

/** Names identify a fixture in reports, proposals and verdict files. */
const uniqueNames = <T extends { name: string }>(items: T[]): boolean => new Set(items.map((i) => i.name)).size === items.length;
export const FixturesFile = z.array(FixtureShape).refine(uniqueNames, "two fixtures have the same name");
const CorpusFile = z.array(CorpusItem).refine(uniqueNames, "two documents have the same name");

export function problems(item: CorpusItem & { expect?: string[] }, rules: RulesFile): string[] {
  const unknownRules = (item.expect ?? []).filter((id) => !Object.hasOwn(rules.rules, id)).map((id) => `there is no rule ${id}`);
  const fields = Object.entries(item.fields).flatMap(([name, value]) => {
    const known = Object.hasOwn(rules.fields, name) ? rules.fields[name] : undefined;
    if (!known) return [`field ${name} is not listed under fields`];
    return known.includes(value) ? [] : [`${name} can not be ${String(value)}`];
  });
  return [...unknownRules, ...fields];
}

function check<T extends CorpusItem>(items: T[], path: string, rules: RulesFile): T[] {
  const found = items.flatMap((item) => problems(item, rules).map((p) => `${item.name}: ${p}`));
  if (found.length > 0) throw new UsageError(`${path} does not fit the rules:\n${found.join("\n")}`);
  return items;
}

export const parseFixtures = (text: string, path: string, rules: RulesFile): Fixture[] =>
  check(parseYaml(text, path, FixturesFile), path, rules);
export const parseCorpus = (text: string, path: string, rules: RulesFile): CorpusItem[] =>
  check(parseYaml(text, path, CorpusFile), path, rules);

export const toInput = (item: CorpusItem): Input => ({ document: readDocument(item.text), fields: item.fields });
