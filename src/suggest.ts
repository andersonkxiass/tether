import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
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
}

const TICKET = /\b[A-Z][A-Z0-9]+-\d+\b/g;
/** Look like ticket keys, but name standards. */
const NOT_TICKETS = /^(UTF|SHA|ISO|RFC|AES|RSA|MD|CVE|TLS|HTTP)-/;
/** One shared ticket is a coincidence too often. */
const MIN_SHARED = 2;
const PER_DOC = 3;
/** A commit this wide (a rename, a formatter) says nothing about which files belong together. */
const MAX_FILES = 50;
const MAX_COMMITS = 5000;

/**
 * Guesses which code a document describes. Documents and code live in different repos and share no
 * commits, so the link is the ticket key: a folder whose commits name the same tickets as the
 * document's commits is a candidate. A person decides.
 */
export async function suggest(config: Config, { docs }: Docs, onlyRepos: string[] = []): Promise<Suggestion[]> {
  const byDoc = await ticketsBy(config.root, config, (file) => file);
  const suggestions: Suggestion[] = [];
  for (const [repo, path] of config.repos) {
    if ((onlyRepos.length > 0 && !onlyRepos.includes(repo)) || !existsSync(path)) continue;
    const byFolder = await ticketsBy(path, config, dirname);
    for (const doc of docs) {
      const mine = byDoc.get(doc.file);
      if (!mine) continue;
      const covered = matcher(doc.covers.filter((c) => c.repo === repo).flatMap((c) => c.globs));
      const candidates: Array<Suggestion & { focus: number }> = [];
      for (const [folder, theirs] of byFolder) {
        if (folder === "." || covered(`${folder}/x`) || !existsSync(join(path, folder))) continue;
        const tickets = [...mine].filter((t) => theirs.has(t)).sort();
        // focus: a folder that every ticket touches matches every document, so it ranks lower.
        if (tickets.length >= MIN_SHARED) candidates.push({ doc: doc.file, repo, glob: `${folder}/**`, tickets, focus: tickets.length / theirs.size });
      }
      candidates.sort((a, b) => b.tickets.length - a.tickets.length || b.focus - a.focus || a.glob.localeCompare(b.glob));
      suggestions.push(...candidates.slice(0, PER_DOC).map(({ focus: _, ...s }) => s));
    }
  }
  return suggestions.sort((a, b) => a.doc.localeCompare(b.doc) || b.tickets.length - a.tickets.length);
}

/** Ticket keys named in the commits of a repo, grouped by what `group` makes of each changed file. */
async function ticketsBy(path: string, config: Config, group: (file: string) => string): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  const args = ["-c", "core.quotePath=false", "log", "--no-merges", `--max-count=${MAX_COMMITS}`, "--name-only", "--relative", "--format=%x01%B%x02"];
  const log = await exec("git", args, path, config.timeoutMs);
  if (log.code !== 0) return result;
  for (const commit of log.stdout.split("\x01").slice(1)) {
    const [message = "", names = ""] = commit.split("\x02");
    const tickets = (message.match(TICKET) ?? []).filter((t) => !NOT_TICKETS.test(t));
    const files = names.split("\n").filter(Boolean);
    if (tickets.length === 0 || files.length > MAX_FILES) continue;
    for (const key of new Set(files.map(group))) {
      const set = result.get(key) ?? new Set();
      tickets.forEach((t) => set.add(t));
      result.set(key, set);
    }
  }
  return result;
}
