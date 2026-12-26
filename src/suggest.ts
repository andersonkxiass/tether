import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { matcher } from "./changed.ts";
import type { Config } from "./config.ts";
import { trackedFiles, type Docs } from "./docs.ts";
import { parseFrontmatterSafe } from "./registry.ts";
import { exec } from "./verifiers.ts";

export interface Suggestion {
  doc: string;
  repo: string;
  glob: string;
  /** Ticket keys found both in commits to the document and in commits to the folder. */
  tickets: string[];
  /** Commits without a ticket key that changed both, when they share a git repo. */
  commits: string[];
  /** How often the document's text names this path. */
  mentions: number;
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
 * Guesses which code a document describes: first the paths its text names, most often first, then
 * the code that the same work changed. Commits belong to the same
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

  const names = await codeNames(config);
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
      const mine = byDoc.get(doc.file) ?? new Set<string>();
      const mentions = mentionsIn(doc.text, names, repo);
      const covered = matcher(doc.covers.filter((c) => c.repo === repo).flatMap((c) => c.globs));
      const candidates: Array<Suggestion & { score: number }> = [];
      for (const glob of new Set([...mentions.keys(), ...byCode.keys()])) {
        const theirs = byCode.get(glob) ?? new Set<string>();
        const named = mentions.get(glob) ?? 0;
        const shared = [...mine].filter((work) => theirs.has(work)).sort();
        if (named === 0 && shared.length < MIN_SHARED) continue;
        const folder = glob.endsWith("/**") ? glob.slice(0, -3) : undefined;
        if (covered(folder ? `${folder}/x` : glob) || !existsSync(join(root, folder ?? glob)) || (folder && docFolders.has(join(root, folder)))) continue;
        const commits = shared.filter((work) => COMMIT.test(work));
        // Code that all work touches shares some with every document, so its own total counts against it.
        candidates.push({ doc: doc.file, repo, glob, tickets: shared.filter((work) => !COMMIT.test(work)), commits, mentions: named, score: shared.length === 0 ? 0 : shared.length / Math.sqrt(mine.size * theirs.size) });
      }
      // On a tie the folder wins: it goes on covering files added to it.
      candidates.sort((a, b) => b.mentions - a.mentions || b.score - a.score || Number(b.glob.endsWith("/**")) - Number(a.glob.endsWith("/**")) || a.glob.localeCompare(b.glob));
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

interface CodePath {
  repo: string;
  path: string;
  glob: string;
}

/** Every tracked file and folder of the repos, by its last name. Markdown is not code. */
async function codeNames(config: Config): Promise<Map<string, CodePath[]>> {
  const names = new Map<string, CodePath[]>();
  const add = (repo: string, path: string, glob: string) => {
    const key = basename(path);
    const list = names.get(key) ?? [];
    list.push({ repo, path, glob });
    names.set(key, list);
  };
  for (const [repo, path] of config.repos) {
    const listed = await trackedFiles(path, config);
    if (typeof listed === "string") continue;
    const folders = new Set<string>();
    for (const file of listed) {
      if (/\.mdx?$/.test(file)) continue;
      add(repo, file, file);
      for (let folder = dirname(file); folder !== "." && !folders.has(folder); folder = dirname(folder)) folders.add(folder);
    }
    for (const folder of folders) add(repo, folder, `${folder}/**`);
  }
  return names;
}

/**
 * Code of a repo that a text names, by whole path or by its end (`flags.ts`, `auth/session.ts`). A
 * name that fits several files says nothing, and a folder needs a slash inside, or every "test" is one.
 */
function mentionsIn(text: string, names: Map<string, CodePath[]>, repo: string): Map<string, number> {
  const parsed = parseFrontmatterSafe(text);
  const body = parsed && parsed !== "invalid-yaml" ? parsed.body : text;
  const found = new Map<string, number>();
  for (const word of body.split(/[\s`'"<>,;:|*]+|\]\(/)) {
    const name = trimPath(word);
    if (!/[/.]/.test(name)) continue;
    const fits = (names.get(basename(name)) ?? []).filter((c) => (c.glob === c.path || name.includes("/")) && (c.path === name || c.path.endsWith(`/${name}`)));
    const exact = fits.filter((c) => c.path === name);
    const [only, ...others] = exact.length > 0 ? exact : fits;
    if (only && others.length === 0 && only.repo === repo) found.set(only.glob, (found.get(only.glob) ?? 0) + 1);
  }
  return found;
}

/** Drops what prose puts around a path: `./`, a final dot or slash, and brackets that are not part of it. */
function trimPath(word: string): string {
  let path = word;
  for (;;) {
    const before = path;
    path = path.replace(/^(?:\.{0,2}\/)+/, "").replace(/[./!?]+$/, "");
    for (const [open, close] of ["()", "[]"] as const) {
      const extra = path.split(open).length - path.split(close).length;
      const inner = path.slice(1, -1);
      const wrapped = path.startsWith(open) && path.endsWith(close) && (!inner.includes(close) || (inner.includes(open) && inner.indexOf(open) < inner.indexOf(close)));
      if (extra > 0 && path.startsWith(open)) path = path.slice(1);
      else if (extra < 0 && path.endsWith(close)) path = path.slice(0, -1);
      else if (wrapped) path = inner;
    }
    if (path === before) return path;
  }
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
