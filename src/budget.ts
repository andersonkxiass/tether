import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { buildAgentIndex, estimateTokens } from "./agent-index.ts";
import { changedFiles, matcher, touches } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Docs } from "./docs.ts";
import { contextFiles, type Rule } from "./registry.ts";

export interface BudgetItem {
  /** always: loaded in every session. index: the rule list. rule, doc: about code that changed. */
  kind: "always" | "index" | "rule" | "doc";
  path: string;
  tokens: number;
}

export interface Budget {
  base: string;
  changedFiles: number;
  /** Repos with no git history: all their rules and documents are counted. */
  withoutHistory: string[];
  items: BudgetItem[];
  estimatedTokens: number;
  maxTokens: number | null;
}

/** Estimates the context files an agent loads to work on what changed since `base`. Each file counts once. */
export async function budget(config: Config, rules: Rule[], { docs }: Docs, base: string, onlyRepos: string[] = []): Promise<Budget> {
  const items = new Map<string, BudgetItem>();
  const add = (kind: BudgetItem["kind"], path: string, text: string) => {
    if (!items.has(path)) items.set(path, { kind, path, tokens: estimateTokens(text) });
  };
  for (const file of await contextFiles(config, config.load.always)) add("always", relative(config.root, file), await readFile(file, "utf8"));
  add("index", "tether index", buildAgentIndex(config, rules, onlyRepos).text);

  let changed = 0;
  const withoutHistory: string[] = [];
  for (const [repo, path] of config.repos) {
    if (onlyRepos.length > 0 && !onlyRepos.includes(repo)) continue;
    if (!existsSync(path)) throw new Error(`repo path not found: ${path} (use --repo-path ${repo}=<dir>, or --repo to leave it out)`);
    const files = await changedFiles(path, base, config);
    if (files === null) withoutHistory.push(repo);
    changed += files?.length ?? 0;
    for (const rule of rules) {
      if (rule.status !== "active" || !rule.scope.includes(repo) || (files !== null && !touches(rule, files))) continue;
      add("rule", relative(config.root, rule.file), await readFile(rule.file, "utf8"));
    }
    for (const doc of docs) {
      if (doc.covers.some((c) => c.repo === repo && (files === null || files.some(matcher(c.globs))))) add("doc", doc.file, doc.text);
    }
  }
  const list = [...items.values()];
  return {
    base,
    changedFiles: changed,
    withoutHistory,
    items: list,
    estimatedTokens: list.reduce((sum, item) => sum + item.tokens, 0),
    maxTokens: config.load.maxTokens ?? null,
  };
}
