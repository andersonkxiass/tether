import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ConfigError, loadConfig, type Config, type LoadConfigOptions } from "./config.ts";
import { exec } from "./verifiers.ts";

export interface Snapshot {
  /** The context as committed at the ref. Its repos are the same checkouts the working config points at. */
  config: Config;
  commit: string;
  dispose(): void;
}

/**
 * Writes the context repo as it was at `ref` to a scratch folder and loads its config from there.
 * With `mergeBase`, uses the commit where HEAD left `ref`, so work that landed on `ref` since does
 * not look like something this branch removed. The original checkout and its index are not touched.
 */
export async function snapshot(config: Config, ref: string, options: LoadConfigOptions, mergeBase = false): Promise<Snapshot> {
  const git = async (args: string[], cwd: string, env?: NodeJS.ProcessEnv) => {
    const result = await exec("git", args, cwd, config.timeoutMs, env);
    return result.code === 0 ? result.stdout.replace(/\n$/, "") : undefined;
  };
  const top = await git(["rev-parse", "--show-toplevel"], config.root);
  if (top === undefined) throw new ConfigError(`${config.root} is not in a git repo, so there is no "${ref}" to read the context from`);
  const prefix = (await git(["rev-parse", "--show-prefix"], config.root)) ?? "";
  let commit = await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], top);
  if (!commit) throw new ConfigError(`the context repo has no commit "${ref}" (in CI, fetch it first)`);
  if (mergeBase) {
    commit = await git(["merge-base", commit, "HEAD"], top);
    if (!commit) throw new ConfigError(`no common commit between "${ref}" and HEAD (in CI, fetch the full history)`);
  }

  const dir = mkdtempSync(join(tmpdir(), "tether-context-"));
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    const tree = join(dir, "tree");
    const written =
      (await git(["read-tree", commit], top, env)) !== undefined && (await git(["checkout-index", "--all", `--prefix=${tree}/`], top, env)) !== undefined;
    if (!written) throw new ConfigError(`could not read the context at ${ref}`);
    const base = loadConfig({ ...options, configPath: join(tree, prefix, basename(config.file)), reposFrom: config.root });
    return { config: { ...base, name: config.name, revision: { commit, dirty: false } }, commit, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
