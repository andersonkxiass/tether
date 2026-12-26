import type { Config } from "./config.ts";
import type { Rule } from "./registry.ts";
import { exec } from "./verifiers.ts";

/**
 * Files changed in a repo since `base`, or null when the repo is not a git work tree (a plain
 * folder has no history, so every rule on it runs). Paths are relative to `repoPath`, also when it is
 * a folder inside a larger git repo.
 */
export async function changedFiles(repoPath: string, base: string, config: Config): Promise<string[] | null> {
  const inside = await exec("git rev-parse --is-inside-work-tree", null, repoPath, config.timeoutMs);
  if (inside.code !== 0 || inside.output.trim() !== "true") return null;
  const quoted = `'${base.replaceAll("'", `'\\''`)}'`;
  const diff = await exec(`git -c core.quotePath=false diff --name-only --relative ${quoted} --`, null, repoPath, config.timeoutMs);
  if (diff.code !== 0) throw new Error(`git diff against ${base} failed in ${repoPath}: ${diff.output.trim()}`);
  const untracked = await exec("git -c core.quotePath=false ls-files --others --exclude-standard", null, repoPath, config.timeoutMs);
  if (untracked.code !== 0) throw new Error(`git ls-files failed in ${repoPath}: ${untracked.output.trim()}`);
  return [...new Set(`${diff.output}\n${untracked.output}`.split("\n").filter(Boolean))].sort();
}

/**
 * Whether a change touches the rule. `watch` globs win; otherwise the verifier's `paths` count as
 * prefixes. A rule with neither looks at the whole repo, so any change touches it.
 */
export function touches(rule: Rule, files: string[]): boolean {
  return files.length > 0 && files.some(watcher(rule) ?? (() => true));
}

/** Tells whether the rule watches a file, or undefined when the rule looks at the whole repo. */
export function watcher(rule: Rule): ((file: string) => boolean) | undefined {
  if (rule.watch) return matcher(rule.watch);
  const paths = rule.verifier.kind === "manual" ? undefined : rule.verifier.paths;
  if (!paths || paths.some((p) => p === "." || p === "./")) return undefined;
  const prefixes = paths.map((p) => p.replace(/^\.\//, "").replace(/\/$/, ""));
  return (file) => prefixes.some((prefix) => file === prefix || file.startsWith(`${prefix}/`));
}

export function matcher(globs: string[]): (file: string) => boolean {
  const patterns = globs.map(globToRegExp);
  return (file) => patterns.some((pattern) => pattern.test(file));
}

/** `**` crosses folders, `*` and `?` stay inside one. */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        source += "(?:.*/)?";
      } else source += ".*";
    } else if (c === "*") source += "[^/]*";
    else if (c === "?") source += "[^/]";
    else source += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}
