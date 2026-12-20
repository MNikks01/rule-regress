// Writes a policy of 300 rules with 3,000 fixtures of about 120 words into a folder, to measure speed: node scripts/large.mjs <folder>
import { writeFileSync } from "node:fs";
const [dir = "."] = process.argv.slice(2);
const word = (n) => `w${n}`;
const rules = Object.fromEntries(
  Array.from({ length: 300 }, (_, r) => [
    `rule-${r}`,
    {
      says: "Generated",
      when: { mentions: Array.from({ length: 5 }, (_, i) => `topic${r} ... ${word(i)}`) },
      require: { sentence: { all: [{ mentions: [`topic${r}`] }, { mentions: ["{percent}", `note${r}*`] }] } },
    },
  ]),
);
const fixtures = Array.from({ length: 3000 }, (_, f) => {
  const filler = Array.from({ length: 110 }, (_, i) => word((f * 7 + i * 13) % 900) + (i % 12 === 11 ? "." : "")).join(" ");
  const ok = Math.floor(f / 300) % 2 === 0;
  return {
    name: `fixture ${f}`,
    text: `${filler} Topic${f % 300} and ${word(f % 5)} ${ok ? "at 5%" : "alone"}.`,
    expect: ok ? [] : [`rule-${f % 300}`],
  };
});
writeFileSync(`${dir}/rules.yml`, JSON.stringify({ version: 1, rules }));
writeFileSync(`${dir}/fixtures.yml`, JSON.stringify(fixtures));
