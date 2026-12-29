import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { Config } from "./config.ts";
import { contextFiles, parseFrontmatterSafe, type Issue } from "./registry.ts";
import { decisionSchema, formatZodIssues, type DecisionData } from "./schema.ts";
import { loadTeam, resolveOwner } from "./team.ts";

export interface Decision extends DecisionData {
  /** Absolute path of the document. */
  file: string;
}

export interface Decisions {
  decisions: Decision[];
  issues: Issue[];
}

/** Reads the decisions the config names. A document that is not checked is always an issue, never dropped in silence. */
export async function loadDecisions(config: Config): Promise<Decisions> {
  const decisions: Decision[] = [];
  const issues: Issue[] = [];
  for (const file of await contextFiles(config, config.decisionGlobs)) {
    const shown = relative(config.root, file);
    const parsed = parseFrontmatterSafe(await readFile(file, "utf8"));
    if (parsed === "invalid-yaml") {
      issues.push({ severity: "error", file: shown, message: "frontmatter is not valid YAML" });
      continue;
    }
    // Prose, or a decision record that does not use tether.
    if (!parsed) continue;
    if (typeof parsed.data !== "object" || parsed.data === null || !("assumptions" in parsed.data)) {
      issues.push({ severity: "warning", file: shown, message: "no assumptions in its frontmatter, so nothing about it is checked" });
      continue;
    }
    const result = decisionSchema.safeParse(parsed.data);
    if (!result.success) {
      for (const message of formatZodIssues(result.error)) issues.push({ severity: "error", file: shown, message });
      continue;
    }
    decisions.push({ ...result.data, file });
  }
  return { decisions, issues };
}

/**
 * Static checks on decisions. Overdue reviews are left to `assumptions`: lint runs on pull requests,
 * whose author did not cause them.
 */
export function lintDecisions(config: Config, { decisions, issues: loadIssues }: Decisions, strict = false): Issue[] {
  const issues = [...loadIssues];
  const team = loadTeam(config);
  const firstFileById = new Map<string, string>();
  for (const decision of decisions) {
    const file = relative(config.root, decision.file);
    const report = (severity: Issue["severity"], message: string) => issues.push({ severity, file, message: `${decision.id}: ${message}` });

    const seen = firstFileById.get(decision.id);
    if (seen) report("error", `duplicate id, also defined in ${seen}`);
    else firstFileById.set(decision.id, file);

    // A broken team file is reported once, by the rules' lint.
    if (team && team.errors.length === 0 && resolveOwner(decision.owner, team).length === 0) {
      const what = decision.owner.startsWith("role:") ? "nobody in the team file has role" : "owner is not in the team file:";
      report("error", `${what} ${decision.owner.replace(/^role:/, "")}`);
    }

    if (decision.replaced_by !== undefined) {
      if (decision.status !== "superseded") report("error", `has replaced_by, but its status is ${decision.status}`);
      if (decision.replaced_by === decision.id || !decisions.some((d) => d.id === decision.replaced_by)) {
        report("error", `replaced_by names ${decision.replaced_by}, which is not another decision`);
      }
    }
    if (decision.status === "accepted" && decision.assumptions.length === 0) report("warning", "accepted with no assumptions, so nothing about it is checked");

    const ids = new Set<string>();
    for (const assumption of decision.assumptions) {
      const problem = (severity: Issue["severity"], message: string) => report(severity, `${assumption.id}: ${message}`);
      if (ids.has(assumption.id)) problem("error", "duplicate assumption id");
      ids.add(assumption.id);
      if (assumption.measure === undefined) continue;
      for (const text of [assumption.measure, assumption.available_if ?? ""]) {
        for (const [, name] of text.matchAll(/\{repo:([^}]+)\}/g)) {
          if (!config.repos.has(name!)) problem("error", `{repo:${name}} names a repo that is not in ${relative(config.root, config.file)}`);
        }
      }
      for (const dir of [...(assumption.fixtures?.broken ?? []), ...(assumption.fixtures?.holding ?? [])]) {
        if (!existsSync(resolve(config.root, dir))) problem("error", `fixture not found: ${dir}`);
      }
      if (decision.status === "accepted" && !assumption.fixtures?.broken?.length) {
        problem(strict ? "error" : "warning", "no broken fixture: nothing shows this measure can find the assumption broken");
      }
    }
  }
  return issues;
}
