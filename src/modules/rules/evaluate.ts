import { type Part, find, parsePhrase } from "./phrase.js";
import { type Condition, type FieldValue, type Rule } from "./schemas.js";
import { type Document, type Sentence } from "./text.js";

export type Fields = Record<string, FieldValue>;
export interface Input {
  document: Document;
  fields: Fields;
}
/** Where a match stands in Document.text. */
export interface Excerpt {
  start: number;
  end: number;
}
export interface Verdict {
  /** `when` was true, so the rule had something to say. */
  applies: boolean;
  fires: boolean;
  excerpts: Excerpt[];
}

const parsed = new Map<string, Part[]>();
function parts(phrase: string): Part[] {
  let p = parsed.get(phrase);
  if (!p) {
    const result = parsePhrase(phrase);
    if (typeof result === "string") throw new Error(`"${phrase}" ${result}`);
    parsed.set(phrase, (p = result));
  }
  return p;
}

function mentions(c: NonNullable<Condition["mentions"]>, scope: Sentence[], words: Set<string>): Excerpt[] {
  const { phrases: listed, except = [] } = Array.isArray(c) ? { phrases: c } : c;
  const phrases = listed.filter((p) => parts(p).every((part) => !("word" in part) || words.has(part.word)));
  if (phrases.length === 0) return [];
  return scope.flatMap((sentence) => {
    const allowed = except.flatMap((p) => find(parts(p), sentence));
    return phrases
      .flatMap((p) => find(parts(p), sentence))
      .filter((m) => !allowed.some((a) => a.from < m.to && m.from < a.to))
      .map((m) => ({ start: sentence[m.from]?.start ?? 0, end: sentence[m.to - 1]?.end ?? 0 }));
  });
}

/** Null when the condition is false, else the words that made it true. `paragraphs` is the part of the document it looks at. */
function holds(c: Condition, paragraphs: Sentence[][], input: Input): Excerpt[] | null {
  if (c.mentions) {
    const found = mentions(c.mentions, paragraphs.flat(), input.document.words);
    return found.length > 0 ? found : null;
  }
  if (c.field) {
    const ok = Object.entries(c.field).every(([name, wanted]) => {
      const value = input.fields[name];
      return value !== undefined && [wanted].flat().includes(value);
    });
    return ok ? [] : null;
  }
  if (c.all) {
    const each = c.all.map((x) => holds(x, paragraphs, input));
    return each.every((x) => x !== null) ? each.flat() : null;
  }
  if (c.any) {
    const some = c.any.map((x) => holds(x, paragraphs, input)).filter((x) => x !== null);
    return some.length > 0 ? some.flat() : null;
  }
  if (c.not) return holds(c.not, paragraphs, input) === null ? [] : null;
  const inner = c.sentence ?? c.paragraph;
  if (!inner) return null;
  // True when one sentence, or one paragraph, satisfies the whole condition by itself.
  const units = c.sentence ? paragraphs.flat().map((s) => [[s]]) : paragraphs.map((p) => [p]);
  const some = units.map((u) => holds(inner, u, input)).filter((x) => x !== null);
  return some.length > 0 ? some.flat() : null;
}

export function evaluate(rule: Rule, input: Input): Verdict {
  const { paragraphs } = input.document;
  const reason = rule.when ? holds(rule.when, paragraphs, input) : [];
  if (reason === null) return { applies: false, fires: false, excerpts: [] };
  if (rule.forbid) {
    const found = holds(rule.forbid, paragraphs, input);
    return { applies: true, fires: found !== null, excerpts: found ?? [] };
  }
  const missing = rule.require !== undefined && holds(rule.require, paragraphs, input) === null;
  // What is missing has no place in the text, so a broken requirement points at what called for it.
  return { applies: true, fires: missing, excerpts: missing ? reason : [] };
}

export const quote = (document: Document, excerpts: Excerpt[]): string[] => [
  ...new Set(excerpts.map((e) => document.text.slice(e.start, e.end).replace(/\s+/g, " "))),
];
