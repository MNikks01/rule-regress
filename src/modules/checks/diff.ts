import { execFileSync } from "node:child_process";
import { type CorpusItem, toInput } from "../fixtures/file.js";
import { UsageError, errorMessage } from "../../lib/errors.js";
import { evaluate, quote } from "../rules/evaluate.js";
import { type RulesFile } from "../rules/schemas.js";

export interface Change {
  document: string;
  rule: string;
  now: "fires" | "silent";
  words: string[];
}
export interface DiffReport {
  documents: number;
  changes: Change[];
  added: string[];
  removed: string[];
}

/** The rules as they were in a commit, branch or tag. */
export function rulesAt(ref: string, dir: string): string {
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 50_000_000, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
  try {
    const commit = git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
    return git("show", `${commit}:./rules.yml`);
  } catch (err) {
    throw new UsageError(`Could not read rules.yml at ${ref}: ${errorMessage(err).split("\n").slice(1, 2).join("") || errorMessage(err)}`);
  }
}

/** What a change to the rules does to documents, whether or not anyone wrote down the right answer. */
export function diff(before: RulesFile, after: RulesFile, documents: CorpusItem[]): DiffReport {
  const ids = [...new Set([...Object.keys(before.rules), ...Object.keys(after.rules)])].sort();
  const changes = documents.flatMap((item) => {
    const input = toInput(item);
    return ids.flatMap((rule): Change[] => {
      const [was, is] = [before.rules[rule], after.rules[rule]].map((r) => (r ? evaluate(r, input) : undefined));
      if ((was?.fires ?? false) === (is?.fires ?? false)) return [];
      const words = quote(input.document, (is?.fires ? is : was)?.excerpts ?? []);
      return [{ document: item.name, rule, now: is?.fires ? "fires" : "silent", words }];
    });
  });
  return {
    documents: documents.length,
    changes,
    added: ids.filter((id) => !before.rules[id]),
    removed: ids.filter((id) => !after.rules[id]),
  };
}
