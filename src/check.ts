import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { changedFiles, touches } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Rule } from "./registry.ts";
import { runVerifier, type Outcome } from "./verifiers.ts";

export interface CheckItem {
  rule: string;
  title: string;
  /** As the rule writes it: a handle, `role:<role>`, or free text without a team file. */
  owner: string;
  repo: string;
  outcome: Outcome | "skipped";
  detail: string;
}

export interface CheckOptions {
  /** Only these repos. */
  repos?: string[];
  /** Only rules whose watched files changed since this git ref (working tree and untracked included). */
  changedSince?: string;
}

/** Runs every active rule's verifier against each repo in its scope. */
export async function check(config: Config, rules: Rule[], options: CheckOptions = {}): Promise<CheckItem[]> {
  const onlyRepos = options.repos ?? [];
  const changes = new Map<string, Promise<string[] | null>>();
  const items: CheckItem[] = [];
  for (const rule of rules) {
    if (rule.status !== "active") continue;
    for (const repo of rule.scope) {
      if (onlyRepos.length > 0 && !onlyRepos.includes(repo)) continue;
      const base = { rule: rule.id, title: rule.title, owner: rule.owner, repo };
      const repoPath = config.repos.get(repo);
      if (!repoPath) {
        items.push({ ...base, outcome: "skipped", detail: `repo "${repo}" is not configured` });
        continue;
      }
      if (!existsSync(repoPath)) {
        items.push({ ...base, outcome: "skipped", detail: `repo path not found: ${repoPath} (use --repo-path ${repo}=<dir>)` });
        continue;
      }
      const since = options.changedSince;
      if (since !== undefined) {
        if (!changes.has(repo)) changes.set(repo, changedFiles(repoPath, since, config));
        let files: string[] | null;
        try {
          files = await changes.get(repo)!;
        } catch (error) {
          items.push({ ...base, outcome: "error", detail: (error as Error).message });
          continue;
        }
        if (files !== null && !touches(rule, files)) {
          items.push({ ...base, outcome: "skipped", detail: `no watched file changed since ${since}` });
          continue;
        }
      }
      const result = await runVerifier(rule.verifier, targetsIn(repoPath, rule), config, repoPath);
      items.push({ ...base, ...result });
    }
  }
  return items;
}

/** Applies the verifier's `paths` to a root: a repo checkout or a fixture that mirrors its layout. */
export function targetsIn(root: string, rule: Rule): string[] {
  const paths = rule.verifier.kind === "manual" ? undefined : rule.verifier.paths;
  return (paths ?? ["."]).map((path) => resolve(root, path));
}
