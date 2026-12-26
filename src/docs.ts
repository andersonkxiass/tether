import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, relative } from "node:path";
import { matcher, watcher } from "./changed.ts";
import { REPO_GLOB, type Config } from "./config.ts";
import { contextFiles, parseFrontmatterSafe, type Issue, type Rule } from "./registry.ts";
import { docSchema, formatZodIssues } from "./schema.ts";
import { exec } from "./verifiers.ts";

export interface Doc {
  /** Relative to the context root. */
  file: string;
  text: string;
  covers: Array<{ repo: string; globs: string[] }>;
}

export interface Docs {
  docs: Doc[];
  issues: Issue[];
}

/** Reads the documents the config names and the code each one says it describes. */
export async function loadDocs(config: Config): Promise<Docs> {
  const docs: Doc[] = [];
  const issues: Issue[] = [];
  // Without this, documents in a repo that is not checked out would vanish and their code would pass.
  for (const glob of config.docs) {
    const repo = REPO_GLOB.exec(glob)?.[1];
    if (repo === undefined || existsSync(config.repos.get(repo)!)) continue;
    issues.push({ severity: "error", file: basename(config.file), message: `docs "${glob}": repo path not found: ${config.repos.get(repo)}` });
  }
  for (const path of await contextFiles(config, config.docs)) {
    const file = relative(config.root, path);
    const text = await readFile(path, "utf8");
    const doc: Doc = { file, text, covers: [] };
    docs.push(doc);
    const parsed = parseFrontmatterSafe(text);
    if (parsed === "invalid-yaml") {
      issues.push({ severity: "error", file, message: "frontmatter is not valid YAML" });
      continue;
    }
    const result = docSchema.safeParse(parsed?.data ?? {});
    if (!result.success) {
      for (const message of formatZodIssues(result.error)) issues.push({ severity: "error", file, message });
      continue;
    }
    for (const [repo, globs] of Object.entries(result.data.covers ?? {})) {
      if (config.repos.has(repo)) doc.covers.push({ repo, globs });
      else issues.push({ severity: "error", file, message: `covers names repo "${repo}", which is not in the config` });
    }
  }
  return { docs, issues };
}

/** A folder where nothing is covered, or the loose uncovered files of a folder that is partly covered (`dir/*`). */
export interface Area {
  path: string;
  files: number;
}

export interface RepoMap {
  repo: string;
  /** null when the repo could not be listed; `detail` says why. */
  files: number | null;
  byDoc: number;
  byRule: number;
  uncovered: number;
  /** Largest first. */
  areas: Area[];
  detail: string;
}

export interface CodeMap {
  docs: Array<{ file: string; covers: Array<{ repo: string; globs: string[]; files: number | null }> }>;
  repos: RepoMap[];
  /** Documents that cannot be read, or that describe code that is not there. */
  issues: Issue[];
}

/**
 * Which documents describe which code, and what neither a document nor a rule covers. A rule that
 * looks at the whole repo covers no file in particular, so it does not count.
 */
export async function codeMap(config: Config, rules: Rule[], { docs, issues }: Docs, onlyRepos: string[] = []): Promise<CodeMap> {
  const found = [...issues];
  const mapped: CodeMap["docs"] = docs.map((doc) => ({ file: doc.file, covers: doc.covers.map((c) => ({ ...c, files: null })) }));
  const repos: RepoMap[] = [];
  for (const [repo, path] of config.repos) {
    if (onlyRepos.length > 0 && !onlyRepos.includes(repo)) continue;
    const listed = await trackedFiles(path, config);
    if (typeof listed === "string") {
      repos.push({ repo, files: null, byDoc: 0, byRule: 0, uncovered: 0, areas: [], detail: listed });
      continue;
    }
    const docMatchers: Array<(file: string) => boolean> = [];
    for (const doc of mapped) {
      for (const cover of doc.covers) {
        if (cover.repo !== repo) continue;
        for (const glob of cover.globs) {
          if (!listed.some(matcher([glob]))) found.push({ severity: "error", file: doc.file, message: `covers ${glob} in ${repo}, which matches no file` });
        }
        const matches = matcher(cover.globs);
        cover.files = listed.filter(matches).length;
        docMatchers.push(matches);
      }
    }
    const ruleMatchers = rules.filter((r) => r.status === "active" && r.scope.includes(repo)).flatMap((r) => watcher(r) ?? []);
    const byDoc = new Set(listed.filter((file) => docMatchers.some((m) => m(file))));
    const byRule = new Set(listed.filter((file) => ruleMatchers.some((m) => m(file))));
    const covered = (file: string) => byDoc.has(file) || byRule.has(file);
    repos.push({
      repo,
      files: listed.length,
      byDoc: byDoc.size,
      byRule: byRule.size,
      uncovered: listed.filter((file) => !covered(file)).length,
      areas: uncoveredAreas(listed, covered),
      detail: "",
    });
  }
  return { docs: mapped, repos, issues: found };
}

/** Collapses uncovered files into the highest folders that hold nothing covered. */
export function uncoveredAreas(files: string[], covered: (file: string) => boolean): Area[] {
  const partly = new Set<string>([""]);
  for (const file of files) if (covered(file)) for (const folder of foldersOf(file)) partly.add(folder);
  const areas = new Map<string, number>();
  for (const file of files) {
    if (covered(file)) continue;
    const folders = foldersOf(file);
    const whole = folders.find((folder) => !partly.has(folder));
    const parent = folders.at(-1);
    const area = whole ? `${whole}/` : parent ? `${parent}/*` : "*";
    areas.set(area, (areas.get(area) ?? 0) + 1);
  }
  return [...areas].map(([path, count]) => ({ path, files: count })).sort((a, b) => b.files - a.files || a.path.localeCompare(b.path));
}

/** Folders above a file, highest first: a/b/c.ts -> a, a/b. */
function foldersOf(file: string): string[] {
  const parts = file.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

/** Files git tracks in a repo, relative to it, or why they cannot be listed. */
export async function trackedFiles(path: string, config: Config): Promise<string[] | string> {
  if (!existsSync(path)) return `repo path not found: ${path}`;
  const result = await exec("git", ["ls-files", "-z"], path, config.timeoutMs);
  if (result.code !== 0) return "not a git checkout";
  return result.stdout.split("\0").filter(Boolean);
}
