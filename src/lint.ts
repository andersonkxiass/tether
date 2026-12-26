import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Config } from "./config.ts";
import type { Issue, Registry, Rule } from "./registry.ts";
import { loadTeam, resolveOwner } from "./team.ts";
import { readBaseline } from "./verifiers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Static checks on the rule registry. Runs no verifier. `strict` makes a rule nothing proves an error. */
export function lint(config: Config, registry: Registry, today: Date = new Date(), strict = false): Issue[] {
  const issues: Issue[] = [...registry.issues];
  const firstFileById = new Map<string, string>();
  const team = loadTeam(config);
  if (team) {
    const teamFile = relative(config.root, config.team!);
    for (const message of team.errors) issues.push({ severity: "error", file: teamFile, message });
  }

  for (const rule of registry.rules) {
    const file = relative(config.root, rule.file);
    const report = (severity: Issue["severity"], message: string) =>
      issues.push({ severity, file, message: `${rule.id}: ${message}` });

    const seen = firstFileById.get(rule.id);
    if (seen) report("error", `duplicate id, also defined in ${seen}`);
    else firstFileById.set(rule.id, file);

    if (team && team.errors.length === 0 && resolveOwner(rule.owner, team).length === 0) {
      const what = rule.owner.startsWith("role:") ? "nobody in the team file has role" : "owner is not in the team file:";
      report("error", `${what} ${rule.owner.replace(/^role:/, "")}`);
    }

    for (const repo of rule.scope) {
      if (!config.repos.has(repo)) report("error", `scope names repo "${repo}", which is not in ${relative(config.root, config.file)}`);
    }

    const verifier = rule.verifier;
    if (verifier.kind === "semgrep" && !existsSync(resolve(config.root, verifier.config))) {
      report("error", `semgrep config not found: ${verifier.config}`);
    }
    if (verifier.kind === "command" && verifier.cwd === "context" && !verifier.run.includes("{target}")) {
      report("error", "command verifier must use {target}, or run with cwd: target, so it can run against repos and fixtures");
    }
    if (verifier.kind === "ratchet") {
      if (verifier.cwd === "context" && !verifier.measure.includes("{target}")) {
        report("error", "ratchet measure must use {target}, or run with cwd: target, so it can run against repos and fixtures");
      }
      try {
        readBaseline(verifier, config);
      } catch (error) {
        report("error", (error as Error).message);
      }
    }
    if (verifier.kind === "command" || verifier.kind === "ratchet") {
      const command = verifier.kind === "command" ? verifier.run : verifier.measure;
      const texts = [command, verifier.available_if ?? "", ...Object.values(verifier.env ?? {})];
      for (const [, name] of texts.join("\n").matchAll(/\{repo:([^}]+)\}/g)) {
        if (!config.repos.has(name!)) report("error", `{repo:${name}} names a repo that is not in ${relative(config.root, config.file)}`);
      }
    }

    for (const dir of fixtureDirs(rule)) {
      if (!existsSync(resolve(config.root, dir))) report("error", `fixture not found: ${dir}`);
    }
    for (const patch of rule.mutants ?? []) {
      if (!existsSync(resolve(config.root, patch))) report("error", `mutant not found: ${patch}`);
    }

    for (const source of Object.keys(rule.expect ?? {})) {
      if (![...(rule.fixtures?.violating ?? []), ...(rule.mutants ?? [])].includes(source)) {
        report("error", `expect names ${source}, which is not a violating fixture or mutant of this rule`);
      }
    }

    if (rule.status !== "active") continue;

    if (verifier.kind !== "manual" && !isProvable(rule)) {
      report(strict ? "error" : "warning", "no violating fixture or mutant: nothing shows this verifier can catch a violation");
    }

    if (rule.review_by) {
      const days = daysUntil(rule.review_by, today);
      if (days < 0) report("error", `review overdue since ${rule.review_by}`);
      else if (days <= config.warnDays) report("warning", `review due in ${days} day(s) (${rule.review_by})`);
    }
  }
  return issues;
}

/** Has at least one case that should make the verifier report a violation. */
export function isProvable(rule: Rule): boolean {
  return (rule.fixtures?.violating?.length ?? 0) > 0 || (rule.mutants?.length ?? 0) > 0;
}

export function fixtureDirs(rule: Rule): string[] {
  return [...(rule.fixtures?.violating ?? []), ...(rule.fixtures?.conforming ?? [])];
}

/** Whole days from today (UTC) to a YYYY-MM-DD date; negative when it is past. */
export function daysUntil(date: string, today: Date): number {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - startOfDayUtc(today)) / DAY_MS);
}

function startOfDayUtc(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}
