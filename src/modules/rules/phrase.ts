import { type Sentence, type Token, tokenize } from "./text.js";

/**
 * Phrases instead of regular expressions: a compliance reviewer can read them, and no phrase can make a match take forever.
 *   guaranteed return     these words, next to each other, in one sentence
 *   guarante*             any word that starts so
 *   {percent} return      a figure: {percent} {money} {number} {year}
 *   beat ... market       up to five words in between
 */
export type Part = { word: string } | { prefix: string } | { figure: Token["kind"] } | { gap: true };

export const MAX_GAP = 5;
const FIGURES = ["percent", "money", "number", "year"] as const;

export function parsePhrase(phrase: string): Part[] | string {
  const parts: Part[] = [];
  for (const piece of phrase.trim().split(/\s+/).filter(Boolean)) {
    const figure = /^\{(.+)\}$/.exec(piece)?.[1];
    if (piece === "...") parts.push({ gap: true });
    else if (figure !== undefined) {
      const kind = FIGURES.find((f) => f === figure);
      if (!kind) return `unknown figure {${figure}}; use ${FIGURES.map((f) => `{${f}}`).join(", ")}`;
      parts.push({ figure: kind });
    } else if (/^[\p{L}\p{N}]+\*$/u.test(piece)) parts.push({ prefix: piece.slice(0, -1).toLowerCase() });
    else if (/[*{}]/.test(piece)) return `"${piece}" is not a word; * goes at the end of a word and figures stand alone`;
    else parts.push(...tokenize(piece.replace(/[‘’]/g, "'")).map((t) => ({ word: t.value })));
  }
  const first = parts[0];
  const last = parts.at(-1);
  if (!first || !last) return "has no words";
  if ("gap" in first || "gap" in last) return '"..." must stand between words';
  if (parts.some((p, i) => "gap" in p && "gap" in (parts[i + 1] ?? {}))) return 'two "..." in a row';
  return parts;
}

function same(part: Part, token: Token): boolean {
  if ("word" in part) return token.value === part.word;
  if ("prefix" in part) return token.value.startsWith(part.prefix);
  // A year is also a number.
  return "figure" in part && (token.kind === part.figure || (part.figure === "number" && token.kind === "year"));
}

/** The end of the match that starts at `at`, or -1. Keeps the set of possible positions, so the work is bounded by words x parts. */
function matchAt(parts: Part[], sentence: Sentence, at: number): number {
  let positions = new Set([at]);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) break;
    const next = new Set<number>();
    for (const p of positions) {
      if ("gap" in part) for (let skip = 0; skip <= MAX_GAP; skip++) next.add(p + skip);
      else {
        const token = sentence[p];
        if (token && same(part, token)) next.add(p + 1);
      }
    }
    if (next.size === 0) return -1;
    positions = next;
  }
  return Math.min(...positions);
}

export interface Span {
  from: number;
  to: number;
}

/** Token positions [from, to) of every match in one sentence. */
export function find(parts: Part[], sentence: Sentence): Span[] {
  const spans: Span[] = [];
  const first = parts[0];
  for (let from = 0; from < sentence.length; from++) {
    const token = sentence[from];
    // Almost every word fails here, before any set is made.
    if (!first || !token || !same(first, token)) continue;
    const to = matchAt(parts, sentence, from);
    if (to > 0) spans.push({ from, to });
  }
  return spans;
}
