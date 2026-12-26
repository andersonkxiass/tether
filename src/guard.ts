import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { globToRegExp } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Doc } from "./docs.ts";
import type { Registry, Rule } from "./registry.ts";
import type { Verifier } from "./schema.ts";
import { compareCounts, readBaseline } from "./verifiers.ts";

export type LossKind = "rule" | "scope" | "verifier" | "watch" | "review" | "fixture" | "mutant" | "expect" | "baseline" | "covers" | "config" | "file";

/** Something that protected the code in the base context and is gone, changed or looser now. */
export interface Loss {
  kind: LossKind;
  /** null when it is not about one rule. */
  rule: string | null;
  message: string;
}

interface Side {
  config: Config;
  registry: Registry;
  docs: Doc[];
}

/**
 * Compares the context with an earlier one and lists what may have made it weaker. It does not
 * judge intent: a verifier that was edited is reported even if it is stricter now, because only a
 * person can tell. Additions, prose, titles and owners are not reported.
 */
export function guard(base: Side, now: Side): Loss[] {
  const losses: Loss[] = [];
  const current = new Map(now.registry.rules.map((rule) => [rule.id, rule]));
  /** Judge files by absolute path in the base context, with the rules that depend on them. */
  const judges = new Map<string, Set<string | null>>();
  const depend = (files: string[], rule: string | null) => {
    for (const file of files) judges.set(file, (judges.get(file) ?? new Set()).add(rule));
  };

  for (const old of base.registry.rules) {
    if (old.status !== "active") continue;
    const lose = (kind: LossKind, message: string) => losses.push({ kind, rule: old.id, message });
    const rule = current.get(old.id);
    if (!rule) {
      const file = relative(base.config.root, old.file);
      const broken = now.registry.issues.some((issue) => issue.file === file);
      lose("rule", broken ? `${file} is no longer a valid rule` : "the rule was removed");
      continue;
    }
    if (rule.status !== "active") {
      lose("rule", `status went from active to ${rule.status}`);
      continue;
    }
    for (const repo of old.scope) if (!rule.scope.includes(repo)) lose("scope", `no longer applies to ${repo}`);
    if (!isDeepStrictEqual(old.verifier, rule.verifier)) lose("verifier", "the verifier definition changed");
    if (rule.watch && !(old.watch && old.watch.every((glob) => rule.watch!.includes(glob)))) {
      if (!isDeepStrictEqual(old.watch, rule.watch)) lose("watch", "watches different files, so check --changed may skip it");
    } else if (old.watch && !rule.watch) lose("watch", "watch was removed, so check --changed may skip it");
    if (old.review_by && !rule.review_by) lose("review", "no longer has a review date");

    for (const kind of ["violating", "conforming"] as const) {
      for (const dir of old.fixtures?.[kind] ?? []) {
        if (!rule.fixtures?.[kind]?.includes(dir)) {
          lose("fixture", `${kind} fixture no longer listed: ${dir}`);
          continue;
        }
        const before = filesIn(resolve(base.config.root, dir));
        depend(before, old.id);
        const known = new Set(before.map((file) => relative(base.config.root, file)));
        for (const file of filesIn(resolve(now.config.root, dir))) {
          const shown = relative(now.config.root, file);
          if (!known.has(shown)) lose("fixture", `file added to the ${kind} fixture: ${shown}`);
        }
      }
    }
    for (const [source, text] of Object.entries(old.expect ?? {})) {
      const listed = rule.fixtures?.violating?.includes(source) || rule.mutants?.includes(source);
      if (listed && rule.expect?.[source] !== text) lose("expect", `the output expected for ${source} changed`);
    }
    for (const patch of old.mutants ?? []) {
      if (rule.mutants?.includes(patch)) depend(filesIn(resolve(base.config.root, patch)), old.id);
      else lose("mutant", `mutant no longer listed: ${patch}`);
    }
    if (old.verifier.kind === "ratchet" && rule.verifier.kind === "ratchet" && old.verifier.baseline === rule.verifier.baseline) {
      try {
        const { grew } = compareCounts(readBaseline(rule.verifier, now.config), readBaseline(old.verifier, base.config));
        for (const [key, n, allowed] of grew) lose("baseline", `${key} went up from ${allowed} to ${n}`);
      } catch (error) {
        lose("baseline", (error as Error).message);
      }
    }
    depend(verifierFiles(old, base.config), old.id);
  }

  for (const [name, path] of base.config.repos) {
    const lose = (message: string) => losses.push({ kind: "config", rule: null, message });
    if (!now.config.repos.has(name)) lose(`repo ${name} was removed from the config`);
    else if (now.config.repos.get(name) !== path) lose(`repo ${name} points somewhere else`);
    const setup = base.config.cloneSetup.get(name);
    if (now.config.cloneSetup.get(name) !== setup) lose(`clone_setup of ${name} changed`);
    if (setup) depend(namedFiles(setup, base.config.root, true), null);
  }
  const covered = new Set(now.docs.flatMap((doc) => doc.covers.flatMap((c) => c.globs.map((glob) => `${c.repo} ${glob}`))));
  for (const doc of base.docs) {
    // The base context is a scratch copy, so a document outside it is shown from the real one.
    const shown = doc.file.startsWith("..") ? relative(now.config.root, resolve(base.config.root, doc.file)) : doc.file;
    for (const { repo, globs } of doc.covers) {
      for (const glob of globs) {
        if (!covered.has(`${repo} ${glob}`)) losses.push({ kind: "covers", rule: null, message: `no document covers ${glob} in ${repo} any more (${shown} did)` });
      }
    }
  }
  for (const glob of base.config.protect) {
    if (!now.config.protect.includes(glob)) losses.push({ kind: "config", rule: null, message: `protect no longer covers ${glob}` });
  }
  if (base.config.protect.length > 0) {
    const patterns = base.config.protect.map(globToRegExp);
    const protectedFiles = filesIn(base.config.root).filter((file) => patterns.some((p) => p.test(relative(base.config.root, file).split(sep).join("/"))));
    depend(protectedFiles, null);
  }

  const baselines = new Set(base.registry.rules.flatMap((r) => (r.verifier.kind === "ratchet" ? [resolve(base.config.root, r.verifier.baseline)] : [])));
  for (const [file, rules] of [...judges].sort(([a], [b]) => a.localeCompare(b))) {
    // Compared by number above: lowering a baseline is what it is for.
    if (baselines.has(file)) continue;
    const shown = relative(base.config.root, file);
    const change = changeOf(file, resolve(now.config.root, shown));
    if (!change) continue;
    const named = [...rules].filter((rule) => rule !== null);
    for (const rule of named.length > 0 ? named : [null]) losses.push({ kind: "file", rule, message: `${change}: ${shown}` });
  }
  return losses.sort((a, b) => (a.rule ?? "~").localeCompare(b.rule ?? "~"));
}

/** The files a rule's verifier is made of: those its commands name, and those named inside them. */
function verifierFiles(rule: Rule, config: Config): string[] {
  const found = new Set<string>();
  const queue = commandsOf(rule.verifier).flatMap((command) => namedFiles(command, config.root, true));
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (found.has(file)) continue;
    found.add(file);
    if (lstatSync(file).size > 1_000_000) continue;
    const text = readFileSync(file, "utf8");
    queue.push(...namedFiles(text, dirname(file), false), ...namedFiles(text, config.root, false));
  }
  return [...found];
}

function commandsOf(verifier: Verifier): string[] {
  switch (verifier.kind) {
    case "manual":
      return [];
    case "semgrep":
      return [verifier.config, verifier.available_if ?? ""];
    case "command":
      return [verifier.run, verifier.available_if ?? "", ...Object.values(verifier.env ?? {})];
    case "ratchet":
      return [verifier.measure, verifier.available_if ?? "", ...Object.values(verifier.env ?? {})];
  }
}

/** Files (and, with `folders`, every file of the folders) that a text names by path relative to `from`. */
function namedFiles(text: string, from: string, folders: boolean): string[] {
  const words = new Set(text.replaceAll("{root}/", "").split(/[\s'"`()[\]{},;=<>|&]+/));
  const files: string[] = [];
  for (const word of words) {
    // A bare word such as "test" is more likely a command than a folder; a path has a dot or a slash.
    if (!/[./]/.test(word) || /^[./]+$/.test(word) || word.length > 300 || isAbsolute(word)) continue;
    const path = resolve(from, word);
    if (!existsSync(path)) continue;
    if (lstatSync(path).isDirectory() ? folders : true) files.push(...filesIn(path));
  }
  return files;
}

/** Every file under a path, or the path itself when it is a file. Installed packages and git data are left out. */
function filesIn(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!lstatSync(path).isDirectory()) return [path];
  return readdirSync(path)
    .filter((name) => name !== "node_modules" && name !== ".git")
    .flatMap((name) => filesIn(join(path, name)));
}

function changeOf(before: string, after: string): "deleted" | "changed" | undefined {
  const stat = lstatSync(after, { throwIfNoEntry: false });
  if (!stat) return "deleted";
  const link = lstatSync(before).isSymbolicLink();
  if (stat.isDirectory() || stat.isSymbolicLink() !== link) return "changed";
  const same = link ? readlinkSync(before) === readlinkSync(after) : readFileSync(before).equals(readFileSync(after));
  return same ? undefined : "changed";
}
