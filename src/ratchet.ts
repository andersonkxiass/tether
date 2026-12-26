import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { targetsIn } from "./check.ts";
import type { Config } from "./config.ts";
import type { Rule } from "./registry.ts";
import { compareCounts, measure, readBaseline, type Counts } from "./verifiers.ts";

/**
 * unchanged: the baseline already matches the code.
 * tightenable: the code is below the baseline; `--write` lowers it.
 * tightened: `--write` lowered it.
 * blocked: the code is above the baseline (a violation): nothing is lowered until it is fixed.
 * skipped / unavailable / error: the rule could not be measured everywhere it applies.
 */
export type RatchetStatus = "unchanged" | "tightenable" | "tightened" | "blocked" | "skipped" | "unavailable" | "error";

export interface RatchetChange {
  key: string;
  from: number;
  /** 0 means the key leaves the baseline. */
  to: number;
}

export interface RatchetItem {
  rule: string;
  title: string;
  baseline: string;
  status: RatchetStatus;
  changes: RatchetChange[];
  detail: string;
  /** Sum of the baseline, before any change this run made. Absent when it could not be read. */
  allowed?: number;
  /** Sum of what the code measures now. Absent when it was not measured everywhere. */
  measured?: number;
}

/**
 * Lowers ratchet baselines to what the code measures now. Numbers only go down: a key above its
 * baseline blocks the rule, and keys are measured in every repo in scope (the highest wins), so a
 * repo that is missing or cannot be measured never lets a baseline drop.
 */
export async function ratchet(config: Config, rules: Rule[], options: { write: boolean }): Promise<RatchetItem[]> {
  const items: RatchetItem[] = [];
  for (const rule of rules) {
    const verifier = rule.verifier;
    if (rule.status !== "active" || verifier.kind !== "ratchet") continue;
    const totals: Pick<RatchetItem, "allowed" | "measured"> = {};
    const item = (status: RatchetStatus, detail: string, changes: RatchetChange[] = []): RatchetItem => ({
      rule: rule.id,
      title: rule.title,
      baseline: verifier.baseline,
      status,
      changes,
      detail,
      ...totals,
    });

    let baseline: Counts;
    try {
      baseline = readBaseline(verifier, config);
      totals.allowed = sum(baseline);
    } catch (error) {
      items.push(item("error", (error as Error).message));
      continue;
    }

    const now: Counts = {};
    let stop: RatchetItem | undefined;
    for (const repo of rule.scope) {
      const repoPath = config.repos.get(repo);
      if (!repoPath || !existsSync(repoPath)) {
        stop = item("skipped", `repo "${repo}" is not available: every repo in scope must be measured before a baseline drops`);
        break;
      }
      const measured = await measure(verifier, targetsIn(repoPath, rule), config, repoPath);
      if ("outcome" in measured) {
        stop = item(measured.outcome === "unavailable" ? "unavailable" : "error", `${repo}: ${measured.detail}`);
        break;
      }
      for (const [key, n] of Object.entries(measured.counts)) now[key] = Math.max(now[key] ?? 0, n);
    }
    if (stop) {
      items.push(stop);
      continue;
    }

    totals.measured = sum(now);
    const { grew, tighter } = compareCounts(now, baseline);
    if (grew.length > 0) {
      items.push(item("blocked", grew.map(([key, n, allowed]) => `${key}: ${n} (baseline ${allowed})`).join("\n")));
      continue;
    }
    const changes = tighter.map(([key, n, allowed]) => ({ key, from: allowed, to: n }));
    if (changes.length === 0) {
      items.push(item("unchanged", ""));
      continue;
    }
    if (options.write) {
      const next = Object.fromEntries(
        Object.entries({ ...baseline, ...Object.fromEntries(changes.map((c) => [c.key, c.to])) })
          .filter(([, n]) => n > 0)
          .sort(([a], [b]) => a.localeCompare(b)),
      );
      writeFileSync(resolve(config.root, verifier.baseline), `${JSON.stringify(next, null, 2)}\n`);
    }
    items.push(item(options.write ? "tightened" : "tightenable", "", changes));
  }
  return items;
}

function sum(counts: Counts): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}
