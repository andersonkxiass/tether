import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { globToRegExp } from "./changed.ts";
import type { Config } from "./config.ts";
import type { Decision, Decisions } from "./decisions.ts";
import type { Doc } from "./docs.ts";
import type { Registry } from "./registry.ts";
import type { AssumptionData, Bounds, Verifier } from "./schema.ts";
import { compareCounts, readBaseline } from "./verifiers.ts";

export type LossKind =
  | "rule" | "scope" | "verifier" | "watch" | "review" | "fixture" | "mutant" | "expect" | "baseline"
  | "decision" | "assumption" | "measure" | "threshold"
  | "covers" | "config" | "file";

/** Something that protected the code in the base context and is gone, changed or looser now. */
export interface Loss {
  kind: LossKind;
  /** null when it is not about one rule. */
  rule: string | null;
  /** `DEC-001`, or `DEC-001/assumption`, when it is about a decision. */
  decision?: string;
  message: string;
}

type Subject = Pick<Loss, "rule" | "decision">;
const CONTEXT: Subject = { rule: null };

interface Side {
  config: Config;
  registry: Registry;
  docs: Doc[];
  decisions: Decisions;
}

/**
 * Compares the context with an earlier one and lists what may have made it weaker. It does not
 * judge intent: a verifier that was edited is reported even if it is stricter now, because only a
 * person can tell. Additions, prose, titles, claims and owners are not reported.
 */
export function guard(base: Side, now: Side): Loss[] {
  const losses: Loss[] = [];
  const current = new Map(now.registry.rules.map((rule) => [rule.id, rule]));
  /** Judge files by absolute path in the base context, with what depends on them: one object per rule or assumption. */
  const judges = new Map<string, Set<Subject>>();
  const depend = (files: string[], subject: Subject) => {
    for (const file of files) judges.set(file, (judges.get(file) ?? new Set()).add(subject));
  };
  /** Fixture folders of one kind: still listed, and nothing added. Edited files are compared with the other judges. */
  const compareFixtures = (kind: string, before: string[] = [], after: string[] = [], subject: Subject) => {
    const lose = (message: string) => losses.push({ kind: "fixture", ...subject, message });
    for (const dir of before) {
      if (!after.includes(dir)) {
        lose(`${kind} fixture no longer listed: ${dir}`);
        continue;
      }
      const files = filesIn(resolve(base.config.root, dir));
      depend(files, subject);
      const known = new Set(files.map((file) => relative(base.config.root, file)));
      for (const file of filesIn(resolve(now.config.root, dir))) {
        const shown = relative(now.config.root, file);
        if (!known.has(shown)) lose(`file added to the ${kind} fixture: ${shown}`);
      }
    }
  };

  for (const old of base.registry.rules) {
    if (old.status !== "active") continue;
    const subject: Subject = { rule: old.id };
    const lose = (kind: LossKind, message: string) => losses.push({ kind, ...subject, message });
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
      compareFixtures(kind, old.fixtures?.[kind], rule.fixtures?.[kind], subject);
    }
    for (const [source, text] of Object.entries(old.expect ?? {})) {
      const listed = rule.fixtures?.violating?.includes(source) || rule.mutants?.includes(source);
      if (listed && rule.expect?.[source] !== text) lose("expect", `the output expected for ${source} changed`);
    }
    for (const patch of old.mutants ?? []) {
      if (rule.mutants?.includes(patch)) depend(filesIn(resolve(base.config.root, patch)), subject);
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
    depend(filesBehind(commandsOf(old.verifier), base.config), subject);
  }

  const decided = new Map(now.decisions.decisions.map((decision) => [decision.id, decision]));
  for (const old of base.decisions.decisions) {
    if (old.status !== "accepted") continue;
    const lose = (message: string) => losses.push({ kind: "decision", rule: null, decision: old.id, message });
    const decision = decided.get(old.id);
    if (!decision) {
      const file = relative(base.config.root, old.file);
      const broken = now.decisions.issues.some((issue) => issue.file === file);
      lose(broken ? `tether can no longer read a decision in ${file}` : "the decision was removed, or the config no longer finds it");
      continue;
    }
    if (decision.status !== "accepted") {
      const problem = decision.status === "draft" ? "status went from accepted to draft" : replacementProblem(old, decision, decided);
      if (problem) lose(problem);
      continue;
    }
    for (const before of old.assumptions) {
      const subject: Subject = { rule: null, decision: `${old.id}/${before.id}` };
      const after = decision.assumptions.find((a) => a.id === before.id);
      if (!after) {
        losses.push({ kind: "assumption", ...subject, message: "the assumption was removed" });
        continue;
      }
      for (const [kind, message] of looserAssumption(before, after)) losses.push({ kind, ...subject, message });
      // Reported above as no longer measured; what measured it does not matter now.
      if (before.measure === undefined || after.measure === undefined) continue;
      for (const kind of ["broken", "holding"] as const) compareFixtures(kind, before.fixtures?.[kind], after.fixtures?.[kind], subject);
      depend(filesBehind([before.measure, before.available_if ?? ""], base.config), subject);
    }
  }

  for (const [name, path] of base.config.repos) {
    const lose = (message: string) => losses.push({ kind: "config", rule: null, message });
    if (!now.config.repos.has(name)) lose(`repo ${name} was removed from the config`);
    else if (now.config.repos.get(name) !== path) lose(`repo ${name} points somewhere else`);
    const setup = base.config.cloneSetup.get(name);
    if (now.config.cloneSetup.get(name) !== setup) lose(`clone_setup of ${name} changed`);
    if (setup) depend(namedFiles(setup, base.config.root, true), CONTEXT);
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
    depend(protectedFiles, CONTEXT);
  }

  const baselines = new Set(base.registry.rules.flatMap((r) => (r.verifier.kind === "ratchet" ? [resolve(base.config.root, r.verifier.baseline)] : [])));
  for (const [file, subjects] of [...judges].sort(([a], [b]) => a.localeCompare(b))) {
    // Compared by number above: lowering a baseline is what it is for.
    if (baselines.has(file)) continue;
    const shown = relative(base.config.root, file);
    const change = changeOf(file, resolve(now.config.root, shown));
    if (!change) continue;
    const named = [...subjects].filter((subject) => subject !== CONTEXT);
    for (const subject of named.length > 0 ? named : [CONTEXT]) losses.push({ kind: "file", ...subject, message: `${change}: ${shown}` });
  }
  const about = (loss: Loss) => loss.rule ?? loss.decision ?? "~";
  return losses.sort((a, b) => about(a).localeCompare(about(b)));
}

/** Why superseding a decision leaves its assumptions unchecked, if it does. Follows a chain to the decision in force. */
function replacementProblem(old: Decision, decision: Decision, decided: Map<string, Decision>): string | undefined {
  const seen = new Set<string>();
  let current = decision;
  while (current.status === "superseded") {
    seen.add(current.id);
    if (current.replaced_by === undefined) return current === decision ? "superseded, but no decision replaces it" : `superseded, and so is ${current.id}, which no decision replaces`;
    const next = decided.get(current.replaced_by);
    if (!next || seen.has(next.id)) return `superseded by ${current.replaced_by}, which is not another decision`;
    current = next;
  }
  if (current.status === "draft") return `superseded by ${current.id}, which is still a draft`;
  if (old.assumptions.length > 0 && current.assumptions.length === 0) return `superseded by ${current.id}, which has no assumptions`;
  return undefined;
}

/**
 * What an assumption lost. Messages name the numbers and not the thresholds, which can be as private
 * as what is measured.
 */
function looserAssumption(before: AssumptionData, after: AssumptionData): Array<[LossKind, string]> {
  const found: Array<[LossKind, string]> = [];
  if (after.review_by > before.review_by) found.push(["review", `review_by moved from ${before.review_by} to ${after.review_by}`]);
  if (after.judge_from !== undefined && after.judge_from > (before.judge_from ?? "")) {
    found.push(["review", `judge_from ${before.judge_from ? `moved from ${before.judge_from} to` : "was added:"} ${after.judge_from}`]);
  }
  if (before.measure === undefined || after.measure === undefined) {
    if (before.measure !== undefined) found.push(["measure", "no longer measured: left to a person"]);
    else if (after.measure !== undefined) found.push(["measure", "measured now, and no longer left to a person"]);
    else if (before.how !== after.how) found.push(["measure", "how changed"]);
    return found;
  }
  for (const field of ["measure", "data", "requires", "available_if"] as const) {
    if (!isDeepStrictEqual(before[field], after[field])) found.push(["measure", `${field} changed`]);
  }
  for (const [name, old] of Object.entries(before.holds ?? {})) {
    const bound = own(after.holds, name);
    if (!bound) {
      found.push(["threshold", `holds no longer looks at ${name}`]);
      continue;
    }
    if (old.min !== undefined && (bound.min === undefined || bound.min < old.min)) found.push(["threshold", `holds accepts a lower ${name}`]);
    if (old.max !== undefined && (bound.max === undefined || bound.max > old.max)) found.push(["threshold", `holds accepts a higher ${name}`]);
  }
  // Asking for more data puts a verdict off, and asking for less gives one on thin evidence.
  for (const name of new Set([...Object.keys(before.needs ?? {}), ...Object.keys(after.needs ?? {})])) {
    if (!isDeepStrictEqual(own(before.needs, name), own(after.needs, name))) found.push(["threshold", `needs changed for ${name}`]);
  }
  return found;
}

function own(bounds: Bounds | undefined, name: string): Bounds[string] | undefined {
  return bounds && Object.hasOwn(bounds, name) ? bounds[name] : undefined;
}

/** The files that commands are made of: those they name, and those named inside them. */
function filesBehind(commands: string[], config: Config): string[] {
  const found = new Set<string>();
  const queue = commands.flatMap((command) => namedFiles(command, config.root, true));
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
