import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { z } from "zod";
import { UsageError, errorMessage } from "./errors.js";

const MAX_CHARACTERS = 20_000_000;

export function readText(path: string): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new UsageError(`Could not read ${path}: ${errorMessage(err)}`);
  }
  if (text.length > MAX_CHARACTERS) throw new UsageError(`${path} is larger than 20 MB`);
  return text;
}

/** Reads YAML or JSON, which is YAML too. */
export function parseYaml<T>(text: string, path: string, schema: z.ZodType<T>): T {
  const doc = parseDocument(text);
  if (doc.errors[0]) throw new UsageError(`${path} is not valid YAML: ${doc.errors[0].message}`);
  let value: unknown;
  try {
    // Throws when aliases multiply out of hand.
    value = doc.toJS({ maxAliasCount: 1000 });
  } catch (err) {
    throw new UsageError(`${path}: ${errorMessage(err)}`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new UsageError(`${path} has mistakes:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
