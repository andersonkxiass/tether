import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { matcher } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Doc } from "./docs.ts";
import { exec } from "./verifiers.ts";

/**
 * updated: the document changed too, in the commit a `Docs-Updated` trailer names (or in the same
 * branch, when document and code share a git repo).
 * unchanged: every commit to the covered code has a `Docs-Unchanged` reason, on it or on a later commit.
 * missing: neither.
 */
export type DriftStatus = "updated" | "unchanged" | "missing";

export interface DriftItem {
  doc: string;
  repo: string;
  /** Covered files the branch changed. */
  files: string[];
  status: DriftStatus;
  /** Whether the document is in the same git repo as the code, so one branch can change both. */
  sameRepo: boolean;
  /** The commit, the reasons given, or why it is missing. */
  detail: string;
}

export interface Drift {
  items: DriftItem[];
  /** Repos that could not be judged. */
  problems: Array<{ repo: string; message: string }>;
}

interface Commit {
  id: string;
  files: string[];
  updated: string[];
  unchanged: string[];
}

/** For each document, whether the commits since `base` that changed its code account for the document. */
export async function drift(config: Config, docs: Doc[], base: string, onlyRepos: string[] = []): Promise<Drift> {
  const result: Drift = { items: [], problems: [] };
  for (const [repo, path] of config.repos) {
    if (onlyRepos.length > 0 && !onlyRepos.includes(repo)) continue;
    const mapped = docs.flatMap((doc) => doc.covers.filter((c) => c.repo === repo).map((c) => ({ doc, globs: c.globs })));
    if (mapped.length === 0) continue;
    try {
      const code = new Git(path, config);
      const branch = await readBranch(code, base);
      const top = await code.top();
      for (const { doc, globs } of mapped) {
        const files = branch.files.filter(matcher(globs));
        if (files.length === 0) continue;
        // The document's own folder: it may live in the context repo, beside the code or in a third repo.
        const path = resolve(config.root, doc.file);
        const home = new Git(dirname(path), config);
        const sameRepo = (await home.top()) === top;
        const verdict =
          sameRepo && (await home.lines("diff", "--name-only", "--relative", branch.from, "HEAD")).includes(basename(path))
            ? { status: "updated" as const, detail: "changed in the same branch" }
            : await judge(doc, globs, branch, code, home);
        result.items.push({ doc: doc.file, repo, files, sameRepo, ...verdict });
      }
    } catch (error) {
      result.problems.push({ repo, message: (error as Error).message });
    }
  }
  return result;
}

interface Branch {
  /** Where the branch left `base`. */
  from: string;
  /** Changed between there and HEAD; a file changed and changed back is not here. */
  files: string[];
  /** Newest first. */
  commits: Commit[];
}

async function readBranch(git: Git, base: string): Promise<Branch> {
  const tip = await git.maybe("rev-parse", "--verify", "--quiet", "--end-of-options", `${base}^{commit}`);
  if (!tip) throw new Error(`no commit "${base}" (in CI, fetch it first)`);
  const from = await git.maybe("merge-base", tip, "HEAD");
  if (!from) throw new Error(`no common commit between "${base}" and HEAD (in CI, fetch the full history)`);
  // git log lists no files for a merge. That is wanted: the commits it brings are judged one by one, and CI
  // often checks out a pull request as a merge nobody wrote a message for.
  const trailer = (key: string) => `%(trailers:key=${key},valueonly,unfold,separator=%x1e)`;
  const log = await git.run(
    "log", "--topo-order", "--name-only", "--relative",
    `--format=%x01%H%x02${trailer("Docs-Updated")}%x02${trailer("Docs-Unchanged")}%x02`, `${from}..HEAD`, "--",
  );
  const values = (text: string) => text.split("\x1e").map((v) => v.trim()).filter(Boolean);
  const commits = log.split("\x01").slice(1).map((entry): Commit => {
    const [id, updated, unchanged, names] = entry.split("\x02") as [string, string, string, string];
    return { id, updated: values(updated), unchanged: values(unchanged), files: names.split("\n").filter(Boolean) };
  });
  return { from, files: await git.lines("diff", "--name-only", "--relative", from, "HEAD"), commits };
}

async function judge(doc: Doc, globs: string[], branch: Branch, code: Git, home: Git): Promise<Pick<DriftItem, "status" | "detail">> {
  const refused: string[] = [];
  for (const value of new Set(branch.commits.flatMap((c) => c.updated))) {
    const why = await refuse(value, doc, globs, branch, code, home);
    if (!why) return { status: "updated", detail: value };
    refused.push(`Docs-Updated: ${value}: ${why}`);
  }
  // A reason speaks for its commit and the ones before it, so it can be added without rewriting the
  // branch, but code committed after it needs its own.
  const covers = matcher(globs);
  const reasons: string[] = [];
  for (const commit of branch.commits) {
    reasons.push(...commit.unchanged);
    if (commit.files.some(covers) && reasons.length === 0) {
      return { status: "missing", detail: [`${commit.id.slice(0, 12)} changes its code, with no trailer that accounts for the document`, ...refused].join("\n") };
    }
  }
  if (reasons.length > 0) return { status: "unchanged", detail: reasons.join("; ") };
  return { status: "missing", detail: ["no trailer accounts for the document", ...refused].join("\n") };
}

/** Why a `Docs-Updated` value does not prove that the document changed for this branch, or undefined when it does. */
async function refuse(value: string, doc: Doc, globs: string[], branch: Branch, code: Git, home: Git): Promise<string | undefined> {
  const id = /^(?:\S+@)?([0-9a-f]{7,40})$/i.exec(value)?.[1];
  if (!id) return "write it as <repo>@<commit>";
  const commit = await home.maybe("rev-parse", "--verify", "--quiet", `${id}^{commit}`);
  if (!commit) return "the document's repo has no such commit (is it pushed, and the full history fetched?)";
  if ((await home.maybe("merge-base", "--is-ancestor", commit, "HEAD")) === undefined) return "that commit is not in the branch checked out in the document's repo (merge it first)";
  const touched = await home.lines("show", "--format=", "--diff-merges=first-parent", "--name-only", "--relative", commit, "--");
  if (!touched.includes(basename(doc.file))) return `that commit does not change ${doc.file}`;
  // Otherwise one old edit of the document could vouch for every later change to the code.
  const last = await code.run("log", "-1", "--format=%ct", branch.from, "--", ...globs.map((glob) => `:(glob)${glob}`));
  const edited = await home.run("show", "-s", "--format=%ct", commit, "--");
  if (last && Number(edited) <= Number(last)) return "that commit is older than the last change to this code before the branch";
  return undefined;
}

/** Git in one folder; paths it prints are relative to that folder. */
class Git {
  readonly #dir: string;
  readonly #config: Config;

  constructor(dir: string, config: Config) {
    this.#dir = dir;
    this.#config = config;
  }

  /** The command's output, or undefined when it fails. */
  async maybe(...args: string[]): Promise<string | undefined> {
    if (!existsSync(this.#dir)) throw new Error(`repo path not found: ${this.#dir}`);
    const result = await exec("git", ["-c", "core.quotePath=false", ...args], this.#dir, this.#config.timeoutMs);
    return result.code === 0 ? result.stdout.trim() : undefined;
  }

  async run(...args: string[]): Promise<string> {
    const output = await this.maybe(...args);
    if (output === undefined) throw new Error(`git ${args[0]} failed in ${this.#dir}`);
    return output;
  }

  async lines(...args: string[]): Promise<string[]> {
    return (await this.run(...args)).split("\n").filter(Boolean);
  }

  async top(): Promise<string> {
    const top = await this.maybe("rev-parse", "--show-toplevel");
    if (!top) throw new Error(`not a git checkout: ${this.#dir}`);
    return top;
  }
}
