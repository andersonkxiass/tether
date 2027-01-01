#!/usr/bin/env node
import { loadTeam, resolveOwner, showOwner, type Team } from "./team.ts";
import { existsSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { budget, type Budget } from "./budget.ts";
import { codeMap, loadDocs, type CodeMap } from "./docs.ts";
import { drift, type Drift } from "./drift.ts";
import { suggest, type Suggestion } from "./suggest.ts";
import { buildAgentIndex } from "./agent-index.ts";
import { assumptions, type AssumptionItem } from "./assumptions.ts";
import { check, type CheckItem } from "./check.ts";
import { ConfigError, loadConfig, type Config } from "./config.ts";
import { lintDecisions, loadDecisions } from "./decisions.ts";
import { coverage, percent } from "./coverage.ts";
import { gaps, type GapItem } from "./gaps.ts";
import { init, InitError } from "./init.ts";
import { guard, type Loss } from "./guard.ts";
import { snapshot } from "./snapshot.ts";
import { lint } from "./lint.ts";
import { ratchet, type RatchetItem } from "./ratchet.ts";
import { compare, readReport } from "./compare.ts";
import { renderReport, report } from "./report.ts";
import { contextTrailer, describe, provenance, type Provenance } from "./provenance.ts";
import { loadRegistry, type Issue } from "./registry.ts";

const VERSION = "0.6.0";

/**
 * Version of the --json output shape. Bumped on any breaking change to it (a removed or renamed
 * field, a changed type); new fields do not bump it.
 */
const SCHEMA_VERSION = 1;

/** Exit codes: 0 clean, 1 findings, 2 usage or config error, 3 a verifier could not run. */
const EXIT = { ok: 0, findings: 1, usage: 2, verifier: 3 } as const;

const HELP = `tether ${VERSION}: tie context-repo rules to deterministic verifiers

Usage: tether <command> [options]

Commands:
  init [dir]  Start a context repo: config, team file, one example rule, its verifier and fixtures
  lint        Validate the rule registry (schema, ids, owners, scopes, refs, review dates)
  coverage    Share of active rules enforced by a verifier, and proven by running gaps
  check       Run each active rule's verifier against the repos in its scope
  gaps        Run each verifier against its fixtures and mutants: does it catch what it claims?
  ratchet     Lower ratchet baselines to what the code measures now (dry run; --write applies)
  report      One page for people: coverage, violations, gaps, ratchets, overdue reviews
  assumptions Do the assumptions behind accepted decisions still hold? For a schedule, not for commits
  guard       List what made the context weaker than at --base: rules, verifiers, fixtures, baselines, decisions
  map         Which documents describe which code, and the code that no document or rule covers
  docs        Did the code change without the document that describes it? (needs --base)
  budget      Estimate the tokens an agent loads for the current change
  index       Print the compact rules index for agents, within a token budget
  rules       List the rules with their owners and verifiers, and where each repo is (for tools: --json)

Options:
  --config <file>         tether.config.yaml (default: search from the current dir upwards)
  --repo <name>           Only this repo (repeatable). check, index, map, docs, budget
  --repo-path <name=dir>  Where a repo is checked out, overriding the config (repeatable)
  --rule <id>             Only this rule (repeatable). check, gaps, ratchet, rules
  --mutant <patch>        gaps: judge this patch instead of the rule's fixtures and mutants
                          (needs exactly one --rule; the rule files are not changed)
  --write                 ratchet: write the lowered baselines
  --changed               check: only rules whose watched files changed (vs HEAD, untracked included)
  --base <ref>            check: compare with this git ref instead of HEAD (implies --changed)
                          budget: the change is everything since this ref (default HEAD)
                          docs: judge the commits since the branch left this ref (required)
                          guard: compare with where the branch left this ref (default HEAD)
  --context-ref <ref>     check: judge with the context repo's rules at this git ref
  --suggest               map: propose links from the paths documents name and the commits they share with code, for a person to review
  --strict                lint, gaps: a rule with no violating fixture or mutant fails
                          lint: so does a measured assumption with no broken fixture
  --show-values           assumptions: also print claims, measured numbers and output, which may be private
  --out <file>            index, report: write to a file instead of stdout
  --format <md|json>      report: Markdown (default) or JSON (same as --json)
  --since <report.json>   report: add what changed since a report saved with --format json
  --json                  Machine-readable output
  -h, --help              Show this help
  -v, --version           Show the version

Owners: a rule's owner is free text, or, with "team: TEAM.md" in the config, a handle or role:<role>
from that file. check, rules and report show it.`;

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: "string" },
        repo: { type: "string", multiple: true },
        "repo-path": { type: "string", multiple: true },
        out: { type: "string" },
        format: { type: "string" },
        since: { type: "string" },
        changed: { type: "boolean", default: false },
        rule: { type: "string", multiple: true },
        write: { type: "boolean", default: false },
        mutant: { type: "string" },
        base: { type: "string" },
        "context-ref": { type: "string" },
        suggest: { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        "show-values": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${HELP}`);
    return EXIT.usage;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    console.log(VERSION);
    return EXIT.ok;
  }
  const command = positionals[0];
  if (values.help || !command || command === "help") {
    console.log(HELP);
    return command || values.help ? EXIT.ok : EXIT.usage;
  }

  if (command === "init") {
    const dir = resolve(process.cwd(), positionals[1] ?? ".");
    try {
      const files = init(dir);
      console.log(`created in ${dir}:\n${files.map((f) => `  ${f}`).join("\n")}\n\nnext: edit repos in tether.config.yaml and the people in TEAM.md, then run tether lint and tether gaps`);
      return EXIT.ok;
    } catch (error) {
      if (error instanceof InitError) {
        console.error(`tether: ${error.message}`);
        return EXIT.usage;
      }
      throw error;
    }
  }

  // Ignoring these would look like protection that is not there.
  if (values["context-ref"] !== undefined && command !== "check") {
    console.error("tether: --context-ref only works with check");
    return EXIT.usage;
  }
  if (values.strict && command !== "lint" && command !== "gaps") {
    console.error("tether: --strict only works with lint and gaps");
    return EXIT.usage;
  }

  if (values["show-values"] && command !== "assumptions") {
    console.error("tether: --show-values only works with assumptions");
    return EXIT.usage;
  }

  if (values.suggest && command !== "map") {
    console.error("tether: --suggest only works with map");
    return EXIT.usage;
  }

  if (values.since !== undefined && command !== "report") {
    console.error("tether: --since only works with report (the other commands take --base <ref>)");
    return EXIT.usage;
  }

  const configOptions = { cwd: process.cwd(), configPath: values.config, repoPaths: values["repo-path"] };
  let config: Config;
  try {
    config = loadConfig(configOptions);
    if (values["context-ref"] !== undefined) {
      const at = await snapshot(config, values["context-ref"], configOptions);
      cleanups.push(at.dispose);
      config = at.config;
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`tether: ${error.message}`);
      return EXIT.usage;
    }
    throw error;
  }
  const registry = await loadRegistry(config);
  const repos = values.repo ?? [];
  for (const repo of repos) {
    if (!config.repos.has(repo)) {
      console.error(`tether: unknown repo "${repo}"; known: ${[...config.repos.keys()].join(", ") || "(none)"}`);
      return EXIT.usage;
    }
  }
  const ruleIds = values.rule ?? [];
  const unknownRules = ruleIds.filter((id) => !registry.rules.some((r) => r.id === id));
  if (unknownRules.length > 0) {
    console.error(`tether: unknown rule ${unknownRules.join(", ")}`);
    return EXIT.usage;
  }
  const selected = ruleIds.length > 0 ? registry.rules.filter((r) => ruleIds.includes(r.id)) : registry.rules;
  const out = (data: object, text: () => string) =>
    console.log(values.json ? JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...data }, null, 2) : text());

  switch (command) {
    case "lint": {
      const loaded = await loadDecisions(config);
      const issues = [...lint(config, registry, new Date(), values.strict), ...lintDecisions(config, loaded, values.strict)];
      const decisions = config.decisionGlobs.length > 0 ? loaded.decisions.length : undefined;
      out({ rules: registry.rules.length, ...(decisions === undefined ? {} : { decisions }), issues }, () => renderIssues(registry.rules.length, issues, decisions));
      return issues.some((i) => i.severity === "error") ? EXIT.findings : EXIT.ok;
    }
    case "coverage": {
      const result = coverage(registry.rules, await gaps(config, registry.rules));
      out(result, () => {
        const rows = [result.total, ...result.byScope].map(
          (r) =>
            `${r.scope.padEnd(24)} ${String(r.active).padStart(6)} ${percent(r.executable, r.active).padStart(10)} ${percent(r.proven, r.active).padStart(7)} ${String(r.manual).padStart(6)}`,
        );
        return [`${"scope".padEnd(24)} ${"active".padStart(6)} ${"executable".padStart(10)} ${"proven".padStart(7)} ${"manual".padStart(6)}`, ...rows, ...(result.total.unjudged > 0 ? [`\n${result.total.unjudged} rule(s) could not be judged here, so they do not count as proven: see tether gaps`] : [])].join("\n");
      });
      return registry.issues.length > 0 ? EXIT.findings : EXIT.ok;
    }
    case "report": {
      if (repos.length > 0 || ruleIds.length > 0) {
        console.error("tether: report covers the whole context; it does not take --repo or --rule");
        return EXIT.usage;
      }
      const format = values.format ?? (values.json ? "json" : "md");
      if (!["md", "json"].includes(format) || (values.json && format !== "json")) {
        console.error(values.json ? "tether: --json and --format md contradict each other" : `tether: --format takes md or json, got "${format}"`);
        return EXIT.usage;
      }
      let earlier;
      try {
        // Before running anything: a wrong file should fail at once. And --out may overwrite it.
        if (values.since !== undefined) earlier = readReport(resolve(process.cwd(), values.since), SCHEMA_VERSION);
      } catch (error) {
        console.error(`tether: ${(error as Error).message}`);
        return EXIT.usage;
      }
      const now = await report(config, registry);
      const result = earlier ? { ...now, changes: compare(earlier, now) } : now;
      const text = format === "json" ? `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...result }, null, 2)}\n` : renderReport(result);
      if (values.out) writeFileSync(resolve(process.cwd(), values.out), text);
      else process.stdout.write(text);
      return registry.issues.length > 0 ? EXIT.findings : EXIT.ok;
    }
    case "check": {
      const changedSince = values.changed || values.base ? (values.base ?? "HEAD") : undefined;
      const items = await check(config, selected, { repos, changedSince });
      const prov = await provenance(config, [...new Set(items.map((i) => i.repo))]);
      out({ provenance: prov, items }, () => `${renderProvenance(prov)}\n${renderCheck(items, loadTeam(config))}${trailerLine(config, prov)}`);
      if (items.some((i) => i.outcome === "violation")) return EXIT.findings;
      if (items.some((i) => i.outcome === "error" || i.outcome === "unavailable")) return EXIT.verifier;
      return EXIT.ok;
    }
    case "assumptions": {
      if (repos.length > 0 || ruleIds.length > 0) {
        console.error("tether: assumptions covers every accepted decision; it does not take --repo or --rule");
        return EXIT.usage;
      }
      if (config.decisionGlobs.length === 0) {
        console.error("tether: no decisions in the config, so there are no assumptions to check");
        return EXIT.usage;
      }
      const { decisions, issues } = await loadDecisions(config);
      // A decision that cannot be read would otherwise drop out without a word.
      const errors = issues.filter((i) => i.severity === "error");
      const items = await assumptions(config, decisions, { showValues: values["show-values"] });
      const prov = await provenance(config, []);
      out({ provenance: prov, issues: errors, items }, () => `${renderProvenance(prov)}\n${renderAssumptions(items, errors, loadTeam(config), config.warnDays)}`);
      if (errors.length > 0 || items.some((i) => ["broken", "overdue", "unproven"].includes(i.outcome))) return EXIT.findings;
      return items.some((i) => i.outcome === "error" || i.outcome === "unavailable") ? EXIT.verifier : EXIT.ok;
    }
    case "gaps": {
      let toJudge = selected;
      if (values.mutant) {
        if (ruleIds.length !== 1) {
          console.error("tether: --mutant needs exactly one --rule");
          return EXIT.usage;
        }
        const patch = resolve(process.cwd(), values.mutant);
        if (!existsSync(patch)) {
          console.error(`tether: no such patch: ${patch}`);
          return EXIT.usage;
        }
        toJudge = selected.map((r) => ({ ...r, fixtures: undefined, mutants: [patch] }));
      }
      const items = await gaps(config, toJudge);
      const repoNames = [...new Set(items.flatMap((i) => i.cases.map((c) => c.repo)).filter((r): r is string => Boolean(r)))];
      const prov = await provenance(config, repoNames);
      out({ provenance: prov, items }, () => `${renderProvenance(prov)}\n${renderGaps(items)}`);
      if (items.some((i) => i.verdict === "gap" || i.verdict === "false-positive" || (values.strict && i.verdict === "untested"))) return EXIT.findings;
      if (items.some((i) => i.verdict === "error" || i.verdict === "unavailable")) return EXIT.verifier;
      return EXIT.ok;
    }
    case "map": {
      if (config.docs.length === 0) console.error("tether: no docs in the config, so only rules count as covering code");
      const docs = await loadDocs(config);
      if (values.suggest) {
        const suggestions = await suggest(config, docs, repos);
        out({ suggestions }, () => renderSuggestions(suggestions));
        return EXIT.ok;
      }
      const result = await codeMap(config, registry.rules, docs, repos);
      out(result, () => renderMap(result));
      return result.issues.length > 0 ? EXIT.findings : EXIT.ok;
    }
    case "docs": {
      if (values.base === undefined || config.docs.length === 0) {
        console.error(values.base === undefined ? "tether: docs needs --base <ref>, such as origin/main" : "tether: no docs in the config, so there is nothing to compare the code with");
        return EXIT.usage;
      }
      const { docs, issues } = await loadDocs(config);
      const result = { ...(await drift(config, docs, values.base, repos)), issues };
      out(result, () => renderDrift(result, config.name));
      // A document whose covers cannot be read would otherwise drop out without a word.
      if (issues.length > 0 || result.items.some((i) => i.status === "missing")) return EXIT.findings;
      return result.problems.length > 0 ? EXIT.verifier : EXIT.ok;
    }
    case "budget": {
      let result;
      try {
        result = await budget(config, registry.rules, await loadDocs(config), values.base ?? "HEAD", repos);
      } catch (error) {
        console.error(`tether: ${(error as Error).message}`);
        return EXIT.usage;
      }
      out(result, () => renderBudget(result));
      return result.maxTokens !== null && result.estimatedTokens > result.maxTokens ? EXIT.findings : EXIT.ok;
    }
    case "guard": {
      let base;
      try {
        base = await snapshot(config, values.base ?? "HEAD", configOptions, true);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        console.error(`tether: ${error.message}`);
        return EXIT.usage;
      }
      cleanups.push(base.dispose);
      const losses = guard(
        { config: base.config, registry: await loadRegistry(base.config), docs: (await loadDocs(base.config)).docs, decisions: await loadDecisions(base.config) },
        { config, registry, docs: (await loadDocs(config)).docs, decisions: await loadDecisions(config) },
      );
      out({ base: base.commit, losses }, () => renderGuard(losses, base.commit));
      return losses.length > 0 ? EXIT.findings : EXIT.ok;
    }
    case "ratchet": {
      const items = await ratchet(config, selected, { write: values.write });
      out({ items }, () => renderRatchet(items, values.write));
      if (items.some((i) => i.status === "blocked" || i.status === "tightenable")) return EXIT.findings;
      if (items.some((i) => i.status === "error" || i.status === "unavailable" || i.status === "skipped")) return EXIT.verifier;
      return EXIT.ok;
    }
    case "rules": {
      const team = loadTeam(config);
      const rules = selected.map(({ file, ...rest }) => ({
        ...rest,
        file: relative(config.root, file),
        ...(team ? { owners: resolveOwner(rest.owner, team) } : {}),
      }));
      out(
        { root: config.root, repos: Object.fromEntries(config.repos), rules },
        () => {
          const owners = rules.map((r) => showOwner(r.owner, team));
          const width = Math.max(0, ...owners.map((o) => o.length));
          return rules.map((r, i) => `${r.id.padEnd(10)} ${r.status.padEnd(10)} ${r.verifier.kind.padEnd(8)} ${owners[i]!.padEnd(width)}  ${r.title}`).join("\n");
        },
      );
      return EXIT.ok;
    }
    case "index": {
      const index = buildAgentIndex(config, registry.rules, repos);
      const over = index.estimatedTokens > index.budgetTokens;
      if (values.out) writeFileSync(resolve(process.cwd(), values.out), index.text);
      if (values.json) console.log(JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...index }, null, 2));
      else if (!values.out) process.stdout.write(index.text);
      console.error(`tether: index ~${index.estimatedTokens} tokens (budget ${index.budgetTokens})${over ? " OVER BUDGET" : ""}`);
      return over ? EXIT.findings : EXIT.ok;
    }
    default:
      console.error(`tether: unknown command "${command}"\n\n${HELP}`);
      return EXIT.usage;
  }
}

const MARK: Record<string, string> = {
  pass: "ok  ",
  caught: "ok  ",
  violation: "FAIL",
  gap: "GAP ",
  "false-positive": "FP  ",
  error: "ERR ",
  unavailable: "n/a ",
  untested: "????",
  vacuous: "void",
  manual: "hand",
  skipped: "skip",
  holds: "ok  ",
  broken: "FAIL",
  unproven: "GAP ",
  overdue: "LATE",
  early: "wait",
  "not-enough-data": "few ",
};

const MAX_AREAS = 20;

function renderMap(map: CodeMap): string {
  const lines: string[] = [];
  for (const doc of map.docs) {
    lines.push(doc.file);
    for (const c of doc.covers) lines.push(`  ${c.repo}: ${c.globs.join(", ")} (${c.files === null ? "not checked" : `${c.files} file(s)`})`);
    if (doc.covers.length === 0) lines.push("  covers nothing: no covers in its frontmatter");
  }
  for (const repo of map.repos) {
    if (repo.files === null) {
      lines.push("", `${repo.repo}: not checked, ${repo.detail}`);
      continue;
    }
    lines.push("", `${repo.repo}: ${repo.files} file(s), ${repo.byDoc} covered by a document, ${repo.byRule} by a rule, ${repo.uncovered} by neither`);
    for (const area of repo.areas.slice(0, MAX_AREAS)) lines.push(`  ${String(area.files).padStart(5)}  ${area.path}`);
    if (repo.areas.length > MAX_AREAS) lines.push(`  and ${repo.areas.length - MAX_AREAS} more area(s): see --json`);
  }
  if (map.issues.length > 0) lines.push("", renderIssues(map.docs.length, map.issues).replace(/ rule\(s\), (?=\d+ error\(s\), \d+ warning\(s\)$)/, " document(s), "));
  return lines.join("\n").trim() || "nothing to map: no docs and no repos";
}

function renderSuggestions(suggestions: Suggestion[]): string {
  if (suggestions.length === 0) return "no suggestions: no document names code it does not cover yet, or shares two commits or ticket keys with it";
  const lines = suggestions.map((s) => {
    const shared = [...s.tickets, ...s.commits.map((id) => id.slice(0, 8))];
    const why = [
      ...(s.mentions > 0 ? [`named ${s.mentions} time(s)`] : []),
      ...(shared.length > 0 ? [`${shared.length} shared: ${shared.slice(0, 5).join(", ")}${shared.length > 5 ? ", ..." : ""}`] : []),
    ];
    return `${s.doc}\n  covers: { ${s.repo}: ["${s.glob}"] }   # ${why.join("; ")}`;
  });
  return `${lines.join("\n")}\n\nguesses from the text and the commit history: read the document and the code before adding one`;
}

function renderDrift({ items, problems, issues }: Drift & { issues: Issue[] }, context: string): string {
  const lines = issues.map((i) => `error     ${i.file}: ${i.message}`);
  for (const p of problems) lines.push(`error     ${p.repo}: ${p.message}`);
  for (const i of items) {
    lines.push(`${i.status.padEnd(9)} ${i.doc} [${i.repo}] ${i.files.length} file(s) changed`, indent(i.detail, 10));
  }
  const missing = items.filter((i) => i.status === "missing");
  if (missing.length > 0) {
    lines.push("");
    if (missing.some((i) => i.sameRepo)) lines.push("change a document that is in the same repo as the code in this branch too");
    if (missing.some((i) => !i.sameRepo)) lines.push("update a document that is in another repo there, and add to a commit here:", `  Docs-Updated: ${context}@<commit>`);
    lines.push("or say why it still holds:", "  Docs-Unchanged: <reason>");
  }
  return lines.join("\n") || "no change to code that a document covers";
}

function renderBudget(b: Budget): string {
  const lines = b.items.map((i) => `${String(i.tokens).padStart(7)}  ${i.kind.padEnd(6)} ${i.path}`);
  lines.push(`${String(b.estimatedTokens).padStart(7)}  total${b.maxTokens === null ? "" : ` (max ${b.maxTokens})${b.estimatedTokens > b.maxTokens ? " OVER" : ""}`}`);
  lines.push("", `for ${b.changedFiles} changed file(s) since ${b.base}. An estimate of context files only: not the code, nor what the session uses`);
  if (b.withoutHistory.length > 0) lines.push(`not a git checkout, so everything about it is counted: ${b.withoutHistory.join(", ")}`);
  return lines.join("\n");
}

function renderGuard(losses: Loss[], base: string): string {
  const since = `compared with ${base.slice(0, 12)}`;
  if (losses.length === 0) return `no protection lost, ${since}`;
  // One edit to a file that many rules use is one thing to review, so it is one line.
  const findings = new Map<string, { loss: Loss; rules: string[] }>();
  for (const loss of losses) {
    const key = `${loss.kind} ${loss.message}`;
    const finding = findings.get(key) ?? { loss, rules: [] };
    finding.rules.push(loss.rule ?? loss.decision ?? "(context)");
    findings.set(key, finding);
  }
  const lines = [...findings.values()].map(({ loss, rules }) => `${loss.kind.padEnd(10)} ${rules.join(", ")}: ${loss.message}`);
  return `${lines.join("\n")}\n\n${lines.length} finding(s) may weaken the context, ${since}: a person should approve them`;
}

function renderRatchet(items: RatchetItem[], write: boolean): string {
  if (items.length === 0) return "no active ratchet rules";
  const lines: string[] = [];
  for (const item of items) {
    lines.push(`${item.status.padEnd(11)} ${item.rule} ${item.baseline}`);
    for (const c of item.changes) lines.push(`             ${c.key}: ${c.from} -> ${c.to}${c.to === 0 ? " (removed)" : ""}`);
    if (item.detail) lines.push(indent(item.detail, 13));
  }
  if (!write && items.some((i) => i.status === "tightenable")) lines.push("\nrun with --write to lower these baselines");
  return lines.join("\n");
}

function renderProvenance(prov: Provenance): string {
  const lines = [`context ${describe(prov.context)}`];
  for (const [repo, revision] of Object.entries(prov.repos)) lines.push(`repo    ${repo} ${describe(revision)}`);
  return lines.join("\n");
}

function trailerLine(config: Config, prov: Provenance): string {
  const trailer = contextTrailer(config, prov.context);
  return trailer ? `\n${trailer}` : prov.context.commit ? "\n(no Context-Ref: the context has uncommitted changes)" : "";
}

function renderAssumptions(items: AssumptionItem[], errors: Issue[], team: Team | undefined, warnDays: number): string {
  const lines = errors.map((i) => `error   ${i.file}: ${i.message}`);
  for (const i of items) {
    lines.push(`${MARK[i.outcome]} ${i.id} ${i.outcome}`);
    if (i.claim !== undefined) lines.push(indent(`claim: ${i.claim}`));
    if (["broken", "overdue", "unproven"].includes(i.outcome)) lines.push(indent(`owner: ${showOwner(i.owner, team)}\nfile: ${i.file}`));
    if (i.detail) lines.push(indent(i.detail));
    if (i.proven === false && i.fixtures.every((f) => f.ok)) lines.push(indent("not proven: it has no broken fixture"));
    if (i.days >= 0 && i.days <= warnDays) lines.push(indent(`review due in ${i.days} day(s) (${i.review_by})`));
    if (i.values) lines.push(indent(`measured: ${JSON.stringify(i.values)}`));
    if (i.output) lines.push(indent(i.output));
  }
  if (items.length === 0) lines.push("no assumptions in accepted decisions");
  else lines.push(summary(items.map((i) => i.outcome)));
  if (items.some((i) => i.outcome === "broken")) lines.push("\na broken assumption is a decision to look at again, not code to fix");
  return lines.join("\n");
}

function renderIssues(ruleCount: number, issues: Issue[], decisionCount?: number): string {
  const errors = issues.filter((i) => i.severity === "error").length;
  const lines = issues.map((i) => `${i.severity === "error" ? "error  " : "warning"} ${i.file}: ${i.message}`);
  lines.push(`${ruleCount} rule(s), ${decisionCount === undefined ? "" : `${decisionCount} decision(s), `}${errors} error(s), ${issues.length - errors} warning(s)`);
  return lines.join("\n");
}

function renderCheck(items: CheckItem[], team: Team | undefined): string {
  const lines = items.map((i) => {
    const owner = i.outcome === "violation" ? `\n${indent(`owner: ${showOwner(i.owner, team)}`)}` : "";
    const head = `${MARK[i.outcome]} ${i.rule} [${i.repo}] ${i.title}${owner}`;
    const detail = [i.outcome === "pass" ? "" : i.detail, i.hint].filter(Boolean).join("\n");
    return detail ? `${head}\n${indent(detail)}` : head;
  });
  lines.push(summary(items.map((i) => i.outcome)));
  return lines.join("\n");
}

function renderGaps(items: GapItem[]): string {
  const lines: string[] = [];
  for (const item of items) {
    lines.push(`${MARK[item.verdict]} ${item.rule} ${item.title}`);
    for (const c of item.cases) {
      const note = c.ok ? "" : c.outcome === "violation" && c.signal ? `  <- without the expected text: ${JSON.stringify(c.signal)}` : `  <- expected ${c.expect}`;
      const label = c.kind === "baseline" ? `clean clone of ${c.repo}` : c.kind === "mutant" ? `mutant ${c.source} [${c.repo}]` : c.source;
      lines.push(`       ${c.ok ? "✓" : "✗"} ${label}: ${c.outcome}${note}`);
      if (!c.ok && c.detail) lines.push(indent(c.detail, 9));
    }
  }
  lines.push(summary(items.map((i) => i.verdict)));
  return lines.join("\n");
}

function summary(keys: string[]): string {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return `\n${[...counts].map(([k, n]) => `${n} ${k}`).join(", ") || "nothing to run"}`;
}

function indent(text: string, by = 7): string {
  const pad = " ".repeat(by);
  return text
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
}

/** Scratch folders to remove when the command ends. */
const cleanups: Array<() => void> = [];

main(process.argv.slice(2)).finally(() => cleanups.forEach((clean) => clean())).then(
  // exitCode, not exit(): exit() can cut off output still buffered for a pipe.
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error);
    process.exitCode = EXIT.usage;
  },
);
