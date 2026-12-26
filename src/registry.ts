import { glob, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { parse } from "yaml";
import { REPO_GLOB, type Config } from "./config.ts";
import { formatZodIssues, ruleSchema, type RuleData } from "./schema.ts";

export interface Rule extends RuleData {
  /** Absolute path of the rule document. */
  file: string;
  /** Markdown after the frontmatter: rationale for humans. */
  body: string;
}

export type Severity = "error" | "warning";

export interface Issue {
  severity: Severity;
  /** Path relative to the context root. */
  file: string;
  message: string;
}

export interface Registry {
  rules: Rule[];
  issues: Issue[];
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export function parseFrontmatter(text: string): { data: unknown; body: string } | undefined {
  const match = FRONTMATTER.exec(text);
  if (!match) return undefined;
  return { data: parse(match[1]!), body: match[2]! };
}

/** Absolute paths of the files that match any of the globs, sorted. Globs start at the context root, or at a repo with `{repo:<name>}/`. */
export async function contextFiles(config: Config, globs: string[]): Promise<string[]> {
  const files = new Set<string>();
  for (const pattern of globs) {
    const [, repo, inRepo] = REPO_GLOB.exec(pattern) ?? [];
    const cwd = repo === undefined ? config.root : config.repos.get(repo)!;
    for await (const entry of glob(inRepo ?? pattern, { cwd })) files.add(resolve(cwd, entry));
  }
  return [...files].sort();
}

export async function loadRegistry(config: Config): Promise<Registry> {
  const rules: Rule[] = [];
  const issues: Issue[] = [];
  for (const file of await contextFiles(config, config.ruleGlobs)) {
    const shown = relative(config.root, file);
    const parsed = parseFrontmatterSafe(await readFile(file, "utf8"));
    if (parsed === "invalid-yaml") {
      issues.push({ severity: "error", file: shown, message: "frontmatter is not valid YAML" });
      continue;
    }
    // Documents without frontmatter are plain prose, not rules: allowed, but they are not enforced.
    if (!parsed) continue;
    const result = ruleSchema.safeParse(parsed.data);
    if (!result.success) {
      for (const message of formatZodIssues(result.error)) issues.push({ severity: "error", file: shown, message });
      continue;
    }
    rules.push({ ...result.data, file, body: parsed.body });
  }
  return { rules, issues };
}

export function parseFrontmatterSafe(text: string): ReturnType<typeof parseFrontmatter> | "invalid-yaml" {
  try {
    return parseFrontmatter(text);
  } catch {
    return "invalid-yaml";
  }
}
