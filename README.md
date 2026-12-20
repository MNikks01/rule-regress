# rule-regress

Regression tests for compliance rules written as code. You write the rules and a set of example documents with the right answers. It runs every rule on every document, then breaks each rule on purpose to see whether your examples would notice. On the command line and as a GitHub Action.

![rule-regress demo](docs/demo.gif)

```yaml
# rules.yml
gross-needs-net:
  says: Performance before fees may be shown only together with performance after fees.
  source: { cite: "17 CFR 275.206(4)-1(d)(1)" }
  when: { mentions: [gross return*, before fees] }
  require: { paragraph: { all: [{ mentions: [gross return*, before fees] }, { mentions: [net return*, after fees] }] } }

# fixtures.yml
- name: Net figure hidden in a footnote
  text: "Gross return of 12.4% in 2025.\n\nOffices in Boston.\n\nAfter fees it was 11.1%."
  expect: [gross-needs-net]
```

A rule that a fixture doesn't list must stay silent on it, so every fixture also tests for false alarms. The full sample, six rules after the SEC marketing rule with 59 fixtures, is in [examples/fund-marketing](examples/fund-marketing). It shows how rules are written and is not legal advice.

## Commands

| Command          | What it does                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `test`           | Runs every rule on every fixture. Also fails if a rule never fires, or never accepts a text it looks at                 |
| `mutate`         | Breaks each rule one small change at a time (a phrase, an exception, a condition) and lists changes no fixture notices  |
| `diff <git ref>` | Lists verdicts that changed since a commit, on the fixtures and on past documents given with `--corpus`                 |
| `score <file>`   | Compares another reviewer's verdicts, a model's for example, with the fixtures. `--baseline` fails only on new mistakes |
| `suggest`        | Proposes fixtures: by Claude with `ANTHROPIC_API_KEY`, from the gaps `mutate` finds without it                          |
| `accept <id>...` | Moves proposals into `fixtures.yml`. Nothing proposed is tested before that                                             |

Exit codes: 0 passed, 1 a check failed, 2 could not run, 130 interrupted. `--help` lists every option, with JSON, JUnit and a GitHub job summary among the outputs.

**Why `mutate`:** the first 18 fixtures of the sample all pass, yet they notice only 35 of 90 broken rules. Deleting the phrase "reviewed by the SEC" would have passed review and CI.

**`score`** reads `{ "fixture name": ["rule-id", ...] }`. A fixture without an answer is an error, never a "found nothing".

## Writing rules

A rule has `says`, an optional `source`, an optional `when`, and either `forbid` or `require`. A condition is one of:

| Condition                           | True when                                                                |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `mentions: [..]`                    | one of the phrases appears. `{ phrases, except }` skips overlapping text |
| `field: { audience: retail }`       | the document's field has that value, or one of a list                    |
| `all: [..]`, `any: [..]`, `not: ..` | as they read                                                             |
| `sentence: ..`, `paragraph: ..`     | one sentence or paragraph satisfies the whole condition by itself        |

Phrases are words, not regular expressions. `guarante*` is any word that starts so, `beat ... market` allows up to five words between, and `{percent}`, `{money}`, `{number}` and `{year}` match figures. Case, hyphens, curly quotes, full-width letters, invisible characters and wrapped lines make no difference. Unknown fields, values and keys are errors, because a misspelled one would be a rule that never applies.

## Run

```bash
pnpm install && pnpm build
node dist/cli.js test --dir examples/fund-marketing
```

Or in Docker, with your folder mounted: `docker build -t rule-regress . && docker run --rm -v "$PWD/examples/fund-marketing:/work:ro" rule-regress test`.

In GitHub Actions:

```yaml
- uses: actions/checkout@v7
  with: { fetch-depth: 0 } # only for base
- uses: MNikks01/rule-regress@<commit sha>
  with:
    dir: policy
    min-caught: 80 # optional; also junit
    base: origin/main # optional: list the verdicts this change flips
```

Development needs Node 24 and pnpm 12: `pnpm lint && pnpm typecheck && pnpm test`. The image test is `scripts/smoke.sh <image>`.

## Tech

TypeScript (ESM, strict), zod, `yaml`, the Anthropic TypeScript SDK, Vitest. No server, database or frontend: it reads two files, runs once and exits.

```
src/cli.ts             commands, options, exit codes
src/modules/rules/     reading a text, phrases, conditions, the rules file
src/modules/fixtures/  the fixtures file
src/modules/checks/    test, mutate, diff, score
src/modules/suggest/   proposals by Claude or from gaps, and accepting them
src/modules/report/    terminal, JUnit, job summary
```

**Measured** on an M-series laptop: 300 rules on 3,000 fixtures of about 120 words take 1.2 seconds to test and 3.9 seconds to mutate (3,300 broken rules), with 325 MB of memory. `node scripts/large.mjs <folder>` writes that policy.

**Safety**

- A rules file can't run code, and no phrase can make a match take forever: the work is bounded by words times phrase length.
- Claude sees the rules, fixture names and the gaps, never the fixtures' texts, which may be marketing that is not public. Its proposals are data: each is checked against the rules file and waits for a person. Where a proposal and today's rules disagree, the output says so.
- The git ref for `diff` is resolved to a commit before use. Names are escaped in the terminal, JUnit and the job summary.
- Timeouts: Claude 2 minutes with one retry, git 30 seconds, every command 5 minutes ([.env.example](.env.example)).
- The image is non-root and runs read-only, without capabilities or a network. CI runs `pnpm audit`, lint, the circular-dependency check, typecheck, tests, the action on a good and a broken policy, the image smoke test and a Trivy scan. CodeQL and Dependabot are on.

**Releases and rollback:** pin the action to a commit; to go back, pin the previous one. The tool keeps no state. In CI, watch for exit code 2: nothing was tested.

## Tradeoffs

- Rules see words, not meaning. "Your money can only grow" is a promise that no phrase list will fully catch. That is what `score` is for: the same fixtures can grade a model that reads for meaning.
- Layout is not seen, so "equally prominent" can be checked only as "in the same paragraph".
- Sentences are split by Unicode rules, so an abbreviation before a capital letter ("the U.S. Fund") ends one. English only.
- Proposals made from gaps repeat what the rules do today. They stop a rule from changing unnoticed; they don't show that it is right.
- Some broken rules make no difference, such as losing a phrase that another one covers. The default bar for `mutate` is therefore 80%, not 100%.
- The quality of Claude's proposals has not been measured. The client is tested against a stand-in for the API.
