import { evaluate } from "../rules/evaluate.js";
import { type Condition, type Rule, type RulesFile } from "../rules/schemas.js";
import { type Case } from "./test.js";

export interface Mutant {
  rule: string;
  /** What was changed, as a person would say it. */
  change: string;
  mutated: Rule;
  /** The phrase this mutant lost, used to propose a fixture. */
  phrase?: string;
}
export interface MutationReport {
  total: number;
  caught: number;
  survivors: Mutant[];
}

type Change = { change: string; to: Condition | undefined; phrase?: string };
const without = <T>(items: T[], i: number): T[] => items.filter((_, j) => j !== i);
const describe = (c: Condition): string => {
  const [key] = Object.keys(c).filter((k) => c[k as keyof Condition] !== undefined);
  if (c.mentions) {
    const first = (Array.isArray(c.mentions) ? c.mentions : c.mentions.phrases)[0] ?? "";
    return `mentions "${first}"…`;
  }
  return c.field ? `field ${Object.keys(c.field).join(", ")}` : (key ?? "");
};

/** Every way to make one condition slightly wrong. `to` undefined means that the whole condition went away. */
function changes(c: Condition): Change[] {
  if (c.mentions) {
    const { phrases, except = [] } = Array.isArray(c.mentions) ? { phrases: c.mentions } : c.mentions;
    const dropped = phrases.length < 2 ? [] : phrases;
    return [
      ...dropped.map((p, i) => ({
        change: `without the phrase "${p}"`,
        to: { mentions: { phrases: without(phrases, i), except } },
        phrase: p,
      })),
      ...except.map((p, i) => ({
        change: `without the exception "${p}"`,
        to: { mentions: { phrases, ...(except.length > 1 ? { except: without(except, i) } : {}) } },
        phrase: p,
      })),
    ];
  }
  if (c.field)
    return Object.entries(c.field).flatMap(([name, wanted]) => {
      const values = [wanted].flat();
      const rest = Object.fromEntries(Object.entries(c.field ?? {}).filter(([n]) => n !== name));
      return [
        ...(values.length > 1
          ? values.map((v, i) => ({ change: `${name} without ${String(v)}`, to: { field: { ...rest, [name]: without(values, i) } } }))
          : []),
        ...(Object.keys(rest).length > 0 ? [{ change: `without looking at ${name}`, to: { field: rest } }] : []),
      ];
    });
  for (const key of ["all", "any"] as const) {
    const items = c[key];
    if (!items) continue;
    return items.flatMap((item, i) => [
      ...(items.length > 1 ? [{ change: `without "${key}: ${describe(item)}"`, to: { [key]: without(items, i) } as Condition }] : []),
      ...changes(item).map((x) => ({ ...x, to: { [key]: items.flatMap((y, j) => (j !== i ? [y] : x.to ? [x.to] : [])) } })),
    ]);
  }
  for (const key of ["not", "sentence", "paragraph"] as const) {
    const inner = c[key];
    if (!inner) continue;
    return [
      ...(key === "not" ? [] : [{ change: `anywhere instead of in one ${key}`, to: inner }]),
      ...changes(inner).map((x) => ({ ...x, to: x.to && { [key]: x.to } })),
    ];
  }
  return [];
}

export function mutants(id: string, rule: Rule): Mutant[] {
  const found: Mutant[] = rule.when ? [{ rule: id, change: "without its `when`", mutated: { ...rule, when: undefined } }] : [];
  for (const key of ["when", "forbid", "require"] as const) {
    const condition = rule[key];
    if (!condition) continue;
    for (const { change, to, phrase } of changes(condition))
      found.push({ rule: id, change: `${key}: ${change}`, mutated: { ...rule, [key]: to }, ...(phrase === undefined ? {} : { phrase }) });
  }
  return found;
}

/** Breaks each rule on purpose, one small change at a time. A change that no fixture notices is a mistake nobody would notice. */
export function mutate(rules: RulesFile, all: Case[]): MutationReport {
  const survivors: Mutant[] = [];
  let total = 0;
  for (const [id, rule] of Object.entries(rules.rules)) {
    const now = all.map((c) => evaluate(rule, c.input).fires);
    for (const mutant of mutants(id, rule)) {
      total++;
      if (!all.some((c, i) => evaluate(mutant.mutated, c.input).fires !== now[i])) survivors.push(mutant);
    }
  }
  return { total, caught: total - survivors.length, survivors };
}
