#!/usr/bin/env node
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type Config, loadConfig } from "./config.js";
import { UsageError, errorMessage } from "./lib/errors.js";
import { count, plain } from "./lib/text.js";
import { parseYaml, readText } from "./lib/yaml.js";
import { diff, rulesAt } from "./modules/checks/diff.js";
import { mutate } from "./modules/checks/mutate.js";
import { VerdictsFile, score } from "./modules/checks/score.js";
import { cases, test } from "./modules/checks/test.js";
import { type Fixture, parseCorpus, parseFixtures } from "./modules/fixtures/file.js";
import * as report from "./modules/report/reports.js";
import { type RulesFile, RulesFile as RulesSchema } from "./modules/rules/schemas.js";
import { proposeWithClaude } from "./modules/suggest/claude.js";
import { proposeFromGaps } from "./modules/suggest/gaps.js";
import { addToFixtures, disagreements, readProposals, usable, writeProposals } from "./modules/suggest/proposals.js";

const HELP = `rule-regress: regression tests for compliance rules written as code

Usage: rule-regress <command> [options]

  test               run every rule on every fixture; a rule the fixture does not list must stay silent
  mutate             break each rule on purpose, one small change at a time, and see whether a fixture notices
  diff <git ref>     which verdicts changed since that commit, branch or tag
  score <file>       compare another reviewer's verdicts, a model's for example, with the fixtures
  suggest            propose fixtures into proposals.yml (uses Claude if ANTHROPIC_API_KEY is set)
  accept <id>...     move proposals into fixtures.yml

  -d, --dir <folder>      where rules.yml and fixtures.yml are (default: here)
      --min-caught <n>    mutate: the share of broken rules to notice, in percent (default 80)
      --corpus <file>     diff: also look at these documents, a list like fixtures.yml without "expect"
      --fail-on-change    diff: exit 1 if a verdict changed
      --baseline <file>   score: fail only on answers this earlier file had right
      --json <path>       also write the report as JSON
      --junit <path>      test: also write it as JUnit XML
  -v, --verbose           test: list the fixtures that passed too

Exit codes: 0 passed, 1 a check failed, 2 could not run, 130 interrupted.`;

const say = (s: string) => process.stdout.write(`${s}\n`);

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        dir: { type: "string", short: "d", default: "." },
        "min-caught": { type: "string", default: "80" },
        corpus: { type: "string" },
        "fail-on-change": { type: "boolean", default: false },
        baseline: { type: "string" },
        json: { type: "string" },
        junit: { type: "string" },
        verbose: { type: "boolean", short: "v", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new UsageError(`${errorMessage(err)}\nSee rule-regress --help`);
  }
}
type Options = ReturnType<typeof parse>["values"];

/** Prints the report, writes the copies that were asked for, and turns it into an exit code. */
function finish(command: string, ok: boolean, text: string, data: unknown, options: Options, config: Config): number {
  say(text);
  if (options.json !== undefined) writeFileSync(options.json, `${JSON.stringify({ ok, ...(data as object) }, null, 2)}\n`);
  if (config.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(config.GITHUB_STEP_SUMMARY, report.summary(command, ok, text));
  return ok ? 0 : 1;
}

async function suggest(config: Config, rules: RulesFile, fixtures: Fixture[], path: string): Promise<void> {
  const all = cases(fixtures);
  const mutation = mutate(rules, all);
  const waiting = readProposals(path);
  let proposals = proposeFromGaps(rules, mutation.survivors, all);
  if (config.ANTHROPIC_API_KEY !== undefined) {
    const llm = {
      apiKey: config.ANTHROPIC_API_KEY,
      model: config.LLM_MODEL,
      timeoutMs: config.LLM_TIMEOUT_MS,
      baseURL: config.ANTHROPIC_BASE_URL,
    };
    try {
      proposals = await proposeWithClaude(llm, rules, fixtures, mutation);
    } catch (err) {
      process.stderr.write(`Claude did not answer (${plain(errorMessage(err))}). Proposing from the gaps that mutate finds instead.\n`);
    }
  }
  const fresh = usable(proposals, fixtures, waiting, rules);
  if (fresh.length === 0) {
    say("Nothing new to propose.");
    return;
  }
  let next = Math.max(0, ...Object.keys(waiting).map((id) => Number(id.slice(1))));
  for (const p of fresh) {
    const id = `p${++next}`;
    waiting[id] = p;
    const differ = disagreements(p, rules);
    say(`${id}  ${plain(p.name)}  (${p.by})`);
    say(`    ${plain(p.text)}`);
    say(`    expects ${p.expect.join(", ") || "nothing"}${differ.length > 0 ? `; today's rules disagree on ${differ.join(", ")}` : ""}`);
    if (p.why !== undefined) say(`    ${plain(p.why)}`);
  }
  writeProposals(path, waiting);
  say(`\n${count(fresh.length, "proposal")} written to ${path}. None counts until you accept it: rule-regress accept p${next}`);
}

function accept(ids: string[], fixturesPath: string, path: string): void {
  if (ids.length === 0) throw new UsageError("Name the proposals to accept, for example: rule-regress accept p1");
  const waiting = readProposals(path);
  const chosen = [...new Set(ids)].map((id) => {
    const proposal = waiting[id];
    if (!proposal) throw new UsageError(`There is no proposal ${id} in ${path}`);
    delete waiting[id];
    return proposal;
  });
  writeFileSync(fixturesPath, addToFixtures(readText(fixturesPath), fixturesPath, chosen));
  writeProposals(path, waiting);
  say(`${count(chosen.length, "fixture")} added to ${fixturesPath}.`);
}

const COMMANDS = { test: 0, mutate: 0, diff: 1, score: 1, suggest: 0, accept: Infinity };

async function main(argv: string[]): Promise<number> {
  const { values: options, positionals } = parse(argv);
  const [command, ...rest] = positionals;
  if (options.help || command === undefined) {
    say(HELP);
    return options.help ? 0 : 2;
  }
  if (!Object.hasOwn(COMMANDS, command)) throw new UsageError(`Unknown command ${command}. See rule-regress --help`);
  const takes = COMMANDS[command as keyof typeof COMMANDS];
  if (rest.length > takes) throw new UsageError(`Unexpected argument ${rest[takes]}`);
  const [argument] = rest;
  if (takes === 1 && argument === undefined) throw new UsageError(`${command} needs one argument. See rule-regress --help`);
  const minimum = Number(options["min-caught"]);
  if (!Number.isInteger(minimum) || minimum < 0 || minimum > 100) throw new UsageError("--min-caught must be a whole number from 0 to 100");

  const config = loadConfig(process.env);
  setTimeout(() => stop(2, `Gave up after RUN_TIMEOUT_MS (${config.RUN_TIMEOUT_MS} ms)`), config.RUN_TIMEOUT_MS).unref();
  const [rulesPath, fixturesPath, proposalsPath] = ["rules.yml", "fixtures.yml", "proposals.yml"].map((f) => join(options.dir, f)) as [
    string,
    string,
    string,
  ];
  const rules = parseYaml(readText(rulesPath), rulesPath, RulesSchema);
  const fixtures = parseFixtures(readText(fixturesPath), fixturesPath, rules);
  if (fixtures.length === 0) throw new UsageError(`${fixturesPath} has no fixtures`);

  if (command === "suggest") {
    await suggest(config, rules, fixtures, proposalsPath);
    return 0;
  }
  if (command === "accept") {
    if (!existsSync(proposalsPath)) throw new UsageError(`There is no ${proposalsPath}. Run rule-regress suggest first`);
    accept(rest, fixturesPath, proposalsPath);
    return 0;
  }
  if (command === "diff") {
    const before = parseYaml(rulesAt(argument ?? "", options.dir), `rules.yml at ${argument}`, RulesSchema);
    const extra = options.corpus === undefined ? [] : parseCorpus(readText(options.corpus), options.corpus, rules);
    const result = diff(before, rules, [...fixtures, ...extra]);
    const ok = !options["fail-on-change"] || result.changes.length === 0;
    return finish("diff", ok, report.diffText(result), result, options, config);
  }
  if (command === "score") {
    const read = (path: string) => parseYaml(readText(path), path, VerdictsFile);
    const result = score(rules, fixtures, read(argument ?? ""), options.baseline === undefined ? undefined : read(options.baseline));
    return finish("score", report.scoreOk(result), report.scoreText(result), result, options, config);
  }
  const all = cases(fixtures);
  const tested = test(rules, all);
  const passed = tested.gaps.length === 0 && tested.fixtures.every((f) => f.mistakes.length === 0);
  if (command === "mutate") {
    // Fixtures that are wrong already can't tell a broken rule from a working one.
    if (tested.fixtures.some((f) => f.mistakes.length > 0)) {
      say(report.testText(tested, false));
      throw new UsageError("Make the tests pass before running mutate");
    }
    const result = mutate(rules, all);
    const ok = report.percent(result) >= minimum;
    return finish("mutate", ok, report.mutationText(result, minimum), result, options, config);
  }
  if (options.junit !== undefined) writeFileSync(options.junit, report.junit(tested));
  return finish("test", passed, report.testText(tested, options.verbose), tested, options, config);
}

function stop(code: number, message: string): never {
  process.stderr.write(`${message}.\n`);
  process.exit(code);
}
process.on("SIGINT", () => stop(130, "Interrupted"));
process.on("SIGTERM", () => stop(130, "Interrupted"));

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(err instanceof UsageError ? `${err.message}\n` : `Could not run: ${plain(errorMessage(err))}\n`);
  process.exitCode = 2;
}
