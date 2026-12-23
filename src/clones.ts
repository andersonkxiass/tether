import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { exec } from "./verifiers.ts";

/**
 * Scratch clones of the configured repos, for mutants. One clone per repo per run, reset between
 * mutants, removed by dispose(). The original repos are only read (git clone --local).
 * Clones start from the repo's HEAD: uncommitted changes in the original are not in them.
 */
export class ClonePool {
  readonly #config: Config;
  readonly #clones = new Map<string, Promise<string>>();
  #root: string | undefined;

  constructor(config: Config) {
    this.#config = config;
  }

  /** A clean clone of `repo`, created and set up on first use. Throws with the reason on failure. */
  async clean(repo: string): Promise<string> {
    let clone = this.#clones.get(repo);
    if (!clone) {
      clone = this.#create(repo);
      this.#clones.set(repo, clone);
    }
    const dir = await clone;
    // -e node_modules keeps dependency links that clone_setup made, even when they are not ignored.
    await this.#git(dir, "git reset -q --hard && git clean -qfd -e node_modules", "reset the clone");
    return dir;
  }

  /** Applies a patch to a clean clone of `repo` and returns the clone's path. */
  async mutate(repo: string, patch: string): Promise<string> {
    const dir = await this.clean(repo);
    await this.#git(dir, `git apply --whitespace=nowarn ${shellQuote(patch)}`, `apply ${patch}`);
    return dir;
  }

  dispose(): void {
    if (this.#root) rmSync(this.#root, { recursive: true, force: true });
    this.#root = undefined;
    this.#clones.clear();
  }

  async #create(repo: string): Promise<string> {
    const source = this.#config.repos.get(repo);
    if (!source) throw new Error(`repo "${repo}" is not configured`);
    this.#root ??= mkdtempSync(join(tmpdir(), "tether-clones-"));
    const dir = join(this.#root, repo);
    await this.#git(this.#root, `git clone -q --local ${shellQuote(source)} ${shellQuote(dir)}`, `clone ${source}`);
    const setup = this.#config.cloneSetup.get(repo);
    if (setup) {
      const command = setup.replaceAll("{source}", shellQuote(source)).replaceAll("{root}", shellQuote(this.#config.root));
      await this.#git(dir, command, "run clone_setup");
    }
    return dir;
  }

  async #git(cwd: string, command: string, what: string): Promise<void> {
    const result = await exec(command, null, cwd, this.#config.timeoutMs);
    if (result.code !== 0) throw new Error(`could not ${what}: ${result.output.trim() || `exit ${result.code}`}`);
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
