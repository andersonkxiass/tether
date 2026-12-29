import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Config } from "./config.ts";
import type { Decision } from "./decisions.ts";
import { daysUntil } from "./lint.ts";
import type { AssumptionData, Bounds } from "./schema.ts";
import { measure, type Counts, type RunResult } from "./verifiers.ts";

/**
 * holds / broken: enough data, and the threshold is met or not.
 * unproven: the measure got a fixture wrong, so what it says about real data counts for nothing.
 * overdue: `review_by` has passed, and the numbers do not already say broken.
 * early: before `judge_from`; nothing is measured, because the data may not exist yet.
 * not-enough-data: `needs` is not met.
 * manual: checked by people.
 * unavailable / error: could not measure.
 */
export type AssumptionOutcome = "holds" | "broken" | "unproven" | "overdue" | "early" | "not-enough-data" | "manual" | "unavailable" | "error";

export interface FixtureResult {
  source: string;
  expect: "broken" | "holds";
  outcome: AssumptionOutcome;
  ok: boolean;
}

export interface AssumptionItem {
  /** `<decision>/<assumption>` */
  id: string;
  decision: string;
  assumption: string;
  owner: string;
  /** The decision, relative to the context root. */
  file: string;
  outcome: AssumptionOutcome;
  /** Written by tether: never holds a measured value or what the measure printed. */
  detail: string;
  /** Names of the numbers that are out of bounds, or missing. */
  numbers: string[];
  review_by: string;
  /** Until `review_by`; negative when overdue. */
  days: number;
  /** The measure was right about every fixture, one of them broken. null when it is not measured. */
  proven: boolean | null;
  fixtures: FixtureResult[];
  /** The rest only with `showValues`: it may be private. */
  claim?: string;
  values?: Counts;
  output?: string;
}

interface Verdict {
  outcome: AssumptionOutcome;
  detail: string;
  numbers: string[];
  values?: Counts;
  output?: string;
}

/** Checks every assumption of every accepted decision. Values stay out of the result unless asked for. */
export async function assumptions(config: Config, decisions: Decision[], options: { showValues?: boolean; today?: Date } = {}): Promise<AssumptionItem[]> {
  const today = options.today ?? new Date();
  const items: AssumptionItem[] = [];
  for (const decision of decisions) {
    if (decision.status !== "accepted") continue;
    for (const assumption of decision.assumptions) {
      const days = daysUntil(assumption.review_by, today);
      const fixtures = await runFixtures(assumption, config);
      const { values, output, ...verdict } = await judge(assumption, fixtures, days, config, today);
      items.push({
        id: `${decision.id}/${assumption.id}`,
        decision: decision.id,
        assumption: assumption.id,
        owner: decision.owner,
        file: relative(config.root, decision.file),
        ...verdict,
        review_by: assumption.review_by,
        days,
        proven: assumption.measure === undefined ? null : fixtures.some((f) => f.expect === "broken") && fixtures.every((f) => f.ok),
        fixtures,
        ...(options.showValues ? { claim: assumption.claim, ...(values ? { values } : {}), ...(output ? { output } : {}) } : {}),
      });
    }
  }
  return items;
}

async function judge(assumption: AssumptionData, fixtures: FixtureResult[], days: number, config: Config, today: Date): Promise<Verdict> {
  const verdict = await judgeData(assumption, fixtures, config, today);
  // A late review must not hide a broken assumption, nor a measure that cannot be trusted.
  if (days >= 0 || verdict.outcome === "broken" || verdict.outcome === "unproven") return verdict;
  const also = verdict.outcome === "holds" || verdict.outcome === "manual" ? "" : `\n${verdict.outcome}${verdict.detail ? `: ${verdict.detail}` : ""}`;
  return { ...verdict, outcome: "overdue", detail: `review was due on ${assumption.review_by}${also}` };
}

async function judgeData(assumption: AssumptionData, fixtures: FixtureResult[], config: Config, today: Date): Promise<Verdict> {
  if (assumption.measure === undefined) return { outcome: "manual", detail: "for a person: see how in the decision", numbers: [] };
  const wrong = fixtures.filter((f) => !f.ok);
  const cannotRun = wrong.find((f) => f.outcome === "unavailable" || f.outcome === "error");
  if (wrong.length > 0) {
    return {
      outcome: cannotRun?.outcome === "unavailable" ? "unavailable" : "unproven",
      detail: wrong.map((f) => `${f.source}: expected ${f.expect}, got ${f.outcome}`).join("\n"),
      numbers: [],
    };
  }
  if (assumption.judge_from !== undefined && daysUntil(assumption.judge_from, today) > 0) {
    return { outcome: "early", detail: `judged from ${assumption.judge_from}`, numbers: [] };
  }
  const data = resolve(config.root, assumption.data!);
  if (!existsSync(data)) return { outcome: "unavailable", detail: `data not found: ${assumption.data}`, numbers: [] };
  return run(assumption, data, config, true);
}

async function runFixtures(assumption: AssumptionData, config: Config): Promise<FixtureResult[]> {
  if (assumption.measure === undefined) return [];
  const results: FixtureResult[] = [];
  for (const [expect, sources] of [["broken", assumption.fixtures?.broken], ["holds", assumption.fixtures?.holding]] as const) {
    for (const source of sources ?? []) {
      const path = resolve(config.root, source);
      const outcome = existsSync(path) ? (await run(assumption, path, config, false)).outcome : "error";
      results.push({ source, expect, outcome, ok: outcome === expect });
    }
  }
  return results;
}

/** Measures one target and compares the numbers. `available_if` is about the real data, so fixtures skip it. */
async function run(assumption: AssumptionData, target: string, config: Config, real: boolean): Promise<Verdict> {
  const measured = await measure(
    {
      kind: "ratchet",
      measure: assumption.measure!,
      baseline: "",
      cwd: "context",
      ...(assumption.requires ? { requires: assumption.requires } : {}),
      ...(real && assumption.available_if ? { available_if: assumption.available_if } : {}),
    },
    [target],
    config,
    config.root,
  );
  if ("outcome" in measured) return { outcome: measured.outcome === "unavailable" ? "unavailable" : "error", detail: reason(measured), numbers: [], output: measured.detail };

  const { counts } = measured;
  const named = new Set([...Object.keys(assumption.needs ?? {}), ...Object.keys(assumption.holds!)]);
  const missing = [...named].filter((name) => !Object.hasOwn(counts, name));
  if (missing.length > 0) return { outcome: "error", detail: `the measure did not print ${missing.join(", ")}`, numbers: missing, values: counts };
  const few = outside(counts, assumption.needs ?? {});
  if (few.length > 0) return { outcome: "not-enough-data", detail: `needs is not met: ${few.join(", ")}`, numbers: few, values: counts };
  const failed = outside(counts, assumption.holds!);
  if (failed.length > 0) return { outcome: "broken", detail: `holds is not met: ${failed.join(", ")}`, numbers: failed, values: counts };
  return { outcome: "holds", detail: "", numbers: [], values: counts };
}

function outside(counts: Counts, bounds: Bounds): string[] {
  return Object.entries(bounds)
    .filter(([name, { min, max }]) => (min !== undefined && counts[name]! < min) || (max !== undefined && counts[name]! > max))
    .map(([name]) => name);
}

/** Why it could not measure, without quoting anything the command printed: that may hold rows or credentials. */
function reason(result: RunResult): string {
  const first = result.detail.split("\n")[0]!;
  const said =
    /^measure (exited \S+|timed out)$/.exec(first)?.[0] ??
    /^[\w.+-]+ is not installed$/.exec(first)?.[0] ??
    (result.outcome === "unavailable" ? "available_if failed" : "the measure did not print a JSON object of non-negative numbers");
  return `${said} (--show-values prints the output)`;
}
