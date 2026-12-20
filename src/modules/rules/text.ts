/** One word or figure, lowercase. A figure keeps its kind so a phrase can ask for "a percentage" instead of a number. */
export interface Token {
  value: string;
  kind: "word" | "number" | "percent" | "money" | "year";
  /** Where it stands in Document.text. */
  start: number;
  end: number;
}
export type Sentence = Token[];
export interface Document {
  text: string;
  paragraphs: Sentence[][];
  /** Every word in it, to rule out most phrases without reading the sentences. */
  words: Set<string>;
}

const NUMBER = String.raw`\d+(?:,\d{2,3})*(?:\.\d+)?`;
const TOKEN = new RegExp(
  [
    String.raw`(?<money>[$₹€£]\s?${NUMBER}|${NUMBER}\s?(?:usd|inr|eur|gbp|dollars|rupees)(?![\p{L}\p{N}]))`,
    String.raw`(?<percent>${NUMBER}\s?(?:%|percent(?![\p{L}\p{N}])))`,
    `(?<number>${NUMBER})`,
    String.raw`(?<word>[\p{L}\p{N}]+(?:'\p{L}+)*)`,
  ].join("|"),
  "giu",
);
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** Hyphens separate words here and in phrases, so "risk-free" and "risk free" are the same. */
export function tokenize(text: string, offset = 0): Token[] {
  return [...text.matchAll(TOKEN)].map((m) => {
    const raw = m[0];
    const g = m.groups ?? {};
    const kind = g.money ? "money" : g.percent ? "percent" : g.number ? (/^(?:19|20)\d\d$/.test(raw) ? "year" : "number") : "word";
    return { value: raw.toLowerCase(), kind, start: offset + m.index, end: offset + m.index + raw.length };
  });
}

/**
 * The same text can be typed in many ways, and a rule must not depend on which: curly or straight quotes, full-width letters,
 * invisible characters inside a word, a line wrapped in the middle of a sentence.
 */
export function normalize(text: string): string {
  return (
    text
      .normalize("NFKC")
      .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "")
      .replace(/[‘’ʼ]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\r\n?/g, "\n")
      .replace(/[^\S\n]+/g, " ")
      // A single line break is a wrapped line, unless the next line starts a list item.
      .replace(/(\S) ?\n(?! ?\n| ?(?:[-*•–]|\d+[.)]) )/g, "$1 ")
      .trim()
  );
}

export function readDocument(raw: string): Document {
  const text = normalize(raw);
  const paragraphs: Sentence[][] = [];
  for (const block of text.matchAll(/(?:(?!\n ?\n)[^])+/g)) {
    const found = [...sentences.segment(block[0])].map((s) => tokenize(s.segment, block.index + s.index)).filter((t) => t.length > 0);
    if (found.length > 0) paragraphs.push(found);
  }
  return { text, paragraphs, words: new Set(paragraphs.flat(2).map((t) => t.value)) };
}
