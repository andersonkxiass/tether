import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import { configSchema, formatZodIssues } from "./schema.ts";

export const CONFIG_FILE = "tether.config.yaml";

export interface Config {
  /** Directory holding the config file: the context repo root. */
  root: string;
  /** The context repo's folder name, for reports. */
  name: string;
  /** Set when the context was read from a git ref instead of the working tree. */
  revision?: { commit: string; dirty: boolean };
  file: string;
  ruleGlobs: string[];
  /** Globs of decisions with assumptions. */
  decisionGlobs: string[];
  /** Repo name -> absolute path. */
  repos: Map<string, string>;
  /** Repo name -> command run in a scratch clone before mutants (see schema). */
  cloneSetup: Map<string, string>;
  /** Globs of documents that map themselves to code. */
  docs: string[];
  load: { always: string[]; maxTokens?: number | undefined };
  /** Globs of extra files `guard` watches, relative to the root. */
  protect: string[];
  budgetTokens: number;
  warnDays: number;
  timeoutMs: number;
  /** Absolute path of the team file, when configured. */
  team?: string;
}

export class ConfigError extends Error {}

/** A glob for files of a configured repo, wherever --repo-path says it is: {repo:app}/docs/*.md */
export const REPO_GLOB = /^\{repo:([^}]+)\}\/(.+)$/;

export function findConfig(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export interface LoadConfigOptions {
  cwd: string;
  configPath?: string;
  /** `name=path` overrides, paths relative to cwd. Used in CI where repos are checked out elsewhere. */
  repoPaths?: string[];
  /** Folder the config's relative repo paths start from. Default: the config's own folder. */
  reposFrom?: string;
}

export function loadConfig(options: LoadConfigOptions): Config {
  const file = options.configPath ? resolve(options.cwd, options.configPath) : findConfig(options.cwd);
  if (!file) throw new ConfigError(`no ${CONFIG_FILE} found from ${options.cwd} upwards; pass --config`);
  if (!existsSync(file)) throw new ConfigError(`config not found: ${file}`);

  let raw: unknown;
  try {
    raw = parse(readFileSync(file, "utf8")) ?? {};
  } catch (error) {
    throw new ConfigError(`${file}: invalid YAML: ${(error as Error).message}`);
  }
  const result = configSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(`${file}:\n  ${formatZodIssues(result.error).join("\n  ")}`);
  }

  const root = dirname(file);
  const repos = new Map<string, string>();
  const cloneSetup = new Map<string, string>();
  for (const [name, entry] of Object.entries(result.data.repos)) {
    const path = typeof entry === "string" ? entry : entry.path;
    repos.set(name, isAbsolute(path) ? path : resolve(options.reposFrom ?? root, path));
    if (typeof entry !== "string" && entry.clone_setup) cloneSetup.set(name, entry.clone_setup);
  }
  for (const override of options.repoPaths ?? []) {
    const eq = override.indexOf("=");
    if (eq <= 0) throw new ConfigError(`--repo-path expects name=path, got "${override}"`);
    repos.set(override.slice(0, eq), resolve(options.cwd, override.slice(eq + 1)));
  }

  for (const glob of [...result.data.docs, ...result.data.load.always]) {
    if (!glob.includes("{repo:")) continue;
    const name = REPO_GLOB.exec(glob)?.[1];
    if (name === undefined) throw new ConfigError(`${file}: write "${glob}" as {repo:<name>}/<glob>`);
    if (!repos.has(name)) throw new ConfigError(`${file}: "${glob}" names repo "${name}", which is not in the config`);
  }

  return {
    root,
    name: basename(root),
    file,
    ruleGlobs: result.data.rules,
    decisionGlobs: result.data.decisions,
    repos,
    cloneSetup,
    docs: result.data.docs,
    load: result.data.load,
    protect: result.data.protect,
    budgetTokens: result.data.index.budgetTokens,
    warnDays: result.data.review.warnDays,
    timeoutMs: result.data.timeoutSeconds * 1000,
    team: result.data.team === undefined ? undefined : resolve(root, result.data.team),
  };
}
