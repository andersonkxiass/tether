import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import { configSchema, formatZodIssues } from "./schema.ts";

export const CONFIG_FILE = "tether.config.yaml";

export interface Config {
  /** Directory holding the config file: the context repo root. */
  root: string;
  file: string;
  ruleGlobs: string[];
  /** Repo name -> absolute path. */
  repos: Map<string, string>;
  /** Repo name -> command run in a scratch clone before mutants (see schema). */
  cloneSetup: Map<string, string>;
  budgetTokens: number;
  warnDays: number;
  timeoutMs: number;
  /** Absolute path of the team file, when configured. */
  team?: string;
}

export class ConfigError extends Error {}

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
    repos.set(name, isAbsolute(path) ? path : resolve(root, path));
    if (typeof entry !== "string" && entry.clone_setup) cloneSetup.set(name, entry.clone_setup);
  }
  for (const override of options.repoPaths ?? []) {
    const eq = override.indexOf("=");
    if (eq <= 0) throw new ConfigError(`--repo-path expects name=path, got "${override}"`);
    repos.set(override.slice(0, eq), resolve(options.cwd, override.slice(eq + 1)));
  }

  return {
    root,
    file,
    ruleGlobs: result.data.rules,
    repos,
    cloneSetup,
    budgetTokens: result.data.index.budgetTokens,
    warnDays: result.data.review.warnDays,
    timeoutMs: result.data.timeoutSeconds * 1000,
    team: result.data.team === undefined ? undefined : resolve(root, result.data.team),
  };
}
