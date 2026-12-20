import { existsSync, writeFileSync } from "node:fs";
import { isSeq, parseDocument, stringify } from "yaml";
import { z } from "zod";
import { UsageError } from "../../lib/errors.js";
import { parseYaml, readText } from "../../lib/yaml.js";
import { type Fixture, FixtureShape, problems, toInput } from "../fixtures/file.js";
import { evaluate } from "../rules/evaluate.js";
import { type RulesFile } from "../rules/schemas.js";

const Proposal = FixtureShape.extend({ by: z.enum(["claude", "gaps"]) });
export type Proposal = z.infer<typeof Proposal>;
const ProposalsFile = z.record(z.string().regex(/^p\d+$/), Proposal);
export type Proposals = z.infer<typeof ProposalsFile>;

export const readProposals = (path: string): Proposals => (existsSync(path) ? parseYaml(readText(path), path, ProposalsFile) : {});

export function writeProposals(path: string, proposals: Proposals): void {
  const head = "# Suggested fixtures. None is tested until a person accepts it: rule-regress accept <id>\n";
  writeFileSync(path, head + stringify(proposals, { lineWidth: 0 }));
}

/** Drops proposals that could not be a fixture: unknown rules or fields, a name or a text that exists. */
export function usable(proposals: Proposal[], fixtures: Fixture[], waiting: Proposals, rules: RulesFile): Proposal[] {
  const known = [...fixtures, ...Object.values(waiting)];
  const seen = new Set(known.flatMap((f) => [`name ${f.name}`, `text ${f.text.trim()}`]));
  return proposals.filter((p) => {
    const { by: _, ...fixture } = p;
    if (problems(p, rules).length > 0 || !FixtureShape.safeParse(fixture).success) return false;
    const keys = [`name ${p.name}`, `text ${p.text.trim()}`];
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });
}

/** Rules on which the proposal and today's rules give different answers. These are the ones worth a person's time first. */
export function disagreements(p: Fixture, rules: RulesFile): string[] {
  const input = toInput(p);
  return Object.entries(rules.rules)
    .filter(([id, rule]) => evaluate(rule, input).fires !== p.expect.includes(id))
    .map(([id]) => id);
}

/** Adds fixtures at the end of the file and keeps the rest of it, comments included. */
export function addToFixtures(text: string, path: string, proposals: Proposal[]): string {
  const doc = parseDocument(text);
  if (!isSeq(doc.contents)) throw new UsageError(`${path} is not a list of fixtures`);
  for (const { by: _, ...fixture } of proposals) doc.add(doc.createNode(fixture));
  return doc.toString({ lineWidth: 0 });
}
