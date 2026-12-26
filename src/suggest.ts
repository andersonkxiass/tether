import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { matcher } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Docs } from "./docs.ts";
import { exec } from "./verifiers.ts";

export interface Suggestion {
  doc: string;
  repo: string;
  glob: string;
  /** Ticket keys found both in commits to the document and in commits to the folder. */
  tickets: string[];
  /** Commits without a ticket key that changed both, when they share a git repo. */
  commits: string[];
}

const TICKET = /\b[A-Z][A-Z0-9]+-\d+\b/g;
/** A full commit id, which no ticket key looks like. */
const COMMIT = /^[0-9a-f]{40,64}$/;
/** Look like ticket keys, but name standards. */
const NOT_TICKETS = /^(UTF|SHA|ISO|RFC|AES|RSA|MD|CVE|TLS|HTTP)-/;
/** One shared ticket or commit is a coincidence too often. */
const MIN_SHARED = 2;
const PER_DOC = 3;
/** A commit this wide (a rename, a formatter) says nothing about which files belong together. */
const MAX_FILES = 50;
const MAX_COMMITS = 5000;

/**
 * Guesses which code a document describes, from work that changed both. Commits belong to the same
 * work when they name the same ticket, which also links repos; a commit that names none is its own
 * work, and links a document to code only inside one repo. A person decides.
 */
export async function suggest(config: Config, { docs }: Docs, onlyRepos: string[] = []): Promise<Suggestion[]> {
  const histories = new Map<string, Promise<Commit[]>>();
  const history = (top: string) => {
    if (!histories.has(top)) histories.set(top, commitsOf(top, config));
    return histories.get(top)!;
  };
  const byDoc = new Map<string, Set<string>>();
  const docFolders = new Set<string>();
  for (const doc of docs) {
    const file = resolve(config.root, doc.file);
    const folder = realpathSync(dirname(file));
    docFolders.add(folder);
    const top = await topOf(folder, config);
    if (top) byDoc.set(doc.file, workBy(await history(top), (f) => [f]).get(relative(top, join(folder, basename(file)))) ?? new Set());
  }

  const suggestions: Suggestion[] = [];
  for (const [repo, path] of config.repos) {
    if ((onlyRepos.length > 0 && !onlyRepos.includes(repo)) || !existsSync(path)) continue;
    const top = await topOf(path, config);
    if (!top) continue;
    const root = realpathSync(path);
    const prefix = relative(top, root);
    const inRepo = (file: string) => (prefix === "" ? file : file.startsWith(`${prefix}/`) ? relative(prefix, file) : undefined);
    const byCode = workBy(await history(top), (path) => {
      const file = inRepo(path);
      if (file === undefined || /\.mdx?$/.test(file)) return [];
      return file.includes("/") ? [`${dirname(file)}/**`, file] : [file];
    });
    for (const doc of docs) {
      const mine = byDoc.get(doc.file);
      if (!mine) continue;
      const covered = matcher(doc.covers.filter((c) => c.repo === repo).flatMap((c) => c.globs));
      const candidates: Array<Suggestion & { score: number }> = [];
      for (const [glob, theirs] of byCode) {
        const shared = [...mine].filter((work) => theirs.has(work)).sort();
        if (shared.length < MIN_SHARED) continue;
        const folder = glob.endsWith("/**") ? glob.slice(0, -3) : undefined;
        if (covered(folder ? `${folder}/x` : glob) || !existsSync(join(root, folder ?? glob)) || (folder && docFolders.has(join(root, folder)))) continue;
        const commits = shared.filter((work) => COMMIT.test(work));
        // Code that all work touches shares some with every document, so its own total counts against it.
        candidates.push({ doc: doc.file, repo, glob, tickets: shared.filter((work) => !COMMIT.test(work)), commits, score: shared.length / Math.sqrt(mine.size * theirs.size) });
      }
      // On a tie the folder wins: it goes on covering files added to it.
      candidates.sort((a, b) => b.score - a.score || Number(b.glob.endsWith("/**")) - Number(a.glob.endsWith("/**")) || a.glob.localeCompare(b.glob));
      const picked: Suggestion[] = [];
      for (const { score: _, ...s } of candidates) {
        if (picked.length === PER_DOC) break;
        if (!picked.some((p) => matcher([p.glob])(s.glob) || matcher([s.glob])(p.glob))) picked.push(s);
      }
      suggestions.push(...picked);
    }
  }
  return suggestions.sort((a, b) => a.doc.localeCompare(b.doc));
}

interface Commit {
  /** The tickets it names, or its own id when it names none. */
  work: string[];
  files: string[];
}

async function topOf(folder: string, config: Config): Promise<string | undefined> {
  const result = await exec("git", ["rev-parse", "--show-toplevel"], folder, config.timeoutMs);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

async function commitsOf(top: string, config: Config): Promise<Commit[]> {
  const args = ["-c", "core.quotePath=false", "log", "--no-merges", `--max-count=${MAX_COMMITS}`, "--name-only", "--format=%x01%H%x02%B%x02"];
  const log = await exec("git", args, top, config.timeoutMs);
  if (log.code !== 0) return [];
  return log.stdout.split("\x01").slice(1).flatMap((entry) => {
    const [id = "", message = "", names = ""] = entry.split("\x02");
    const files = names.split("\n").filter(Boolean);
    if (files.length > MAX_FILES) return [];
    const tickets = (message.match(TICKET) ?? []).filter((t) => !NOT_TICKETS.test(t));
    return [{ work: tickets.length > 0 ? tickets : [id], files }];
  });
}

/** The work that touched each group of files; a file can be in several groups or in none. */
function workBy(commits: Commit[], groups: (file: string) => string[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const { work, files } of commits) {
    for (const key of new Set(files.flatMap(groups))) {
      const set = result.get(key) ?? new Set();
      work.forEach((w) => set.add(w));
      result.set(key, set);
    }
  }
  return result;
}
