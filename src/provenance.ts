import type { Config } from "./config.ts";
import { exec } from "./verifiers.ts";

export interface Revision {
  /** Full commit hash, or null when the folder is not a git checkout. */
  commit: string | null;
  /** Uncommitted or untracked changes: the commit alone does not describe what was checked. */
  dirty: boolean;
}

export interface Provenance {
  context: Revision;
  repos: Record<string, Revision>;
}

/** Which revision of the context and of each repo a run looked at. */
export async function provenance(config: Config, repos: string[]): Promise<Provenance> {
  const result: Provenance = { context: await revision(config.root, config), repos: {} };
  for (const repo of repos) {
    const path = config.repos.get(repo);
    if (path) result.repos[repo] = await revision(path, config);
  }
  return result;
}

async function revision(dir: string, config: Config): Promise<Revision> {
  const head = await exec("git rev-parse HEAD", null, dir, config.timeoutMs);
  if (head.code !== 0) return { commit: null, dirty: false };
  const status = await exec("git status --porcelain", null, dir, config.timeoutMs);
  return { commit: head.output.trim(), dirty: status.code !== 0 || status.output.trim() !== "" };
}

export function describe(revision: Revision): string {
  if (!revision.commit) return "not a git checkout";
  return `${revision.commit.slice(0, 12)}${revision.dirty ? " +uncommitted changes" : ""}`;
}

/** A trailer for the code repo's PR or commit, naming the context the change was checked against. */
export function contextTrailer(config: Config, context: Revision): string | null {
  if (!context.commit || context.dirty) return null;
  const name = config.root.split("/").filter(Boolean).pop() ?? "context";
  return `Context-Ref: ${name}@${context.commit.slice(0, 12)}`;
}
