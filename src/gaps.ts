import { resolve } from "node:path";
import { targetsIn } from "./check.ts";
import { ClonePool } from "./clones.ts";
import type { Config } from "./config.ts";
import type { Rule } from "./registry.ts";
import { runVerifier, type Outcome } from "./verifiers.ts";

/**
 * caught: every violating fixture and mutant was flagged, and every conforming case passed.
 * gap: a violating fixture or mutant passed, or was flagged without the text the rule expects: the
 * verifier misses a violation it claims to cover.
 * false-positive: a conforming fixture was flagged.
 * untested: no violating fixture or mutant, so nothing shows the verifier works.
 * manual / unavailable / error: the verifier could not be judged.
 */
export type Verdict = "caught" | "gap" | "false-positive" | "untested" | "manual" | "unavailable" | "error";

export interface GapCase {
  /**
   * fixture: a folder mirroring the repo layout.
   * baseline: a clean scratch clone, which must pass before its mutants can be judged.
   * mutant: a patch applied to a scratch clone.
   */
  kind: "fixture" | "baseline" | "mutant";
  expect: "violation" | "pass";
  /** Fixture folder, patch file, or repo name for a baseline. */
  source: string;
  repo?: string;
  outcome: Outcome;
  /** Text the output had to contain (the rule's `expect`), when the case has one. */
  signal?: string;
  /** The outcome is the expected one and, with a `signal`, the output contains it. */
  ok: boolean;
  detail: string;
}

export interface GapItem {
  rule: string;
  title: string;
  verdict: Verdict;
  cases: GapCase[];
}

/** Proves each verifier against its fixtures and mutants: the rule's own mutation test. */
export async function gaps(config: Config, rules: Rule[]): Promise<GapItem[]> {
  const pool = new ClonePool(config);
  try {
    const items: GapItem[] = [];
    for (const rule of rules) {
      if (rule.status !== "active") continue;
      const base = { rule: rule.id, title: rule.title };
      if (rule.verifier.kind === "manual") {
        items.push({ ...base, verdict: "manual", cases: [] });
        continue;
      }
      const cases = [...(await fixtureCases(config, rule)), ...(await mutantCases(config, rule, pool))];
      items.push({ ...base, verdict: verdictOf(cases), cases });
    }
    return items;
  } finally {
    pool.dispose();
  }
}

async function fixtureCases(config: Config, rule: Rule): Promise<GapCase[]> {
  const plan = [
    ...(rule.fixtures?.violating ?? []).map((source) => ({ expect: "violation" as const, source })),
    ...(rule.fixtures?.conforming ?? []).map((source) => ({ expect: "pass" as const, source })),
  ];
  const cases: GapCase[] = [];
  for (const step of plan) {
    const fixtureRoot = resolve(config.root, step.source);
    cases.push({ kind: "fixture", ...step, ...(await judge(config, rule, fixtureRoot, step.expect, step.source)) });
  }
  return cases;
}

async function mutantCases(config: Config, rule: Rule, pool: ClonePool): Promise<GapCase[]> {
  const patches = rule.mutants ?? [];
  if (patches.length === 0) return [];
  const cases: GapCase[] = [];
  for (const repo of rule.scope) {
    const run = async (kind: GapCase["kind"], source: string, prepare: () => Promise<string>) => {
      const expect = kind === "baseline" ? "pass" : "violation";
      let dir: string;
      try {
        dir = await prepare();
      } catch (error) {
        cases.push({ kind, expect, source, repo, outcome: "error", ok: false, detail: (error as Error).message });
        return false;
      }
      const result = await judge(config, rule, dir, expect, source);
      cases.push({ kind, expect, source, repo, ...result });
      return result.ok;
    };
    // A clone that fails before any mutant means the setup (or HEAD itself) is broken: judging
    // mutants on it would report noise, so they are skipped.
    if (!(await run("baseline", repo, () => pool.clean(repo)))) continue;
    for (const patch of patches) await run("mutant", patch, () => pool.mutate(repo, resolve(config.root, patch)));
  }
  return cases;
}

/** Runs the verifier on one case. A violation without the text the rule expects is not a catch. */
async function judge(config: Config, rule: Rule, root: string, expect: GapCase["expect"], source: string): Promise<Pick<GapCase, "outcome" | "detail" | "signal" | "ok">> {
  let output = "";
  const { outcome, detail } = await runVerifier(rule.verifier, targetsIn(root, rule), config, root, (text) => (output = text));
  const signal = expect === "violation" ? rule.expect?.[source] : undefined;
  const ok = accepts(expect, outcome) && (signal === undefined || output.includes(signal));
  return { outcome, detail, ...(signal === undefined ? {} : { signal }), ok };
}

/** A vacuous run is fine where a pass is expected, and a gap where a violation is. */
function accepts(expect: GapCase["expect"], outcome: Outcome): boolean {
  return expect === "violation" ? outcome === "violation" : outcome === "pass" || outcome === "vacuous";
}

function verdictOf(cases: GapCase[]): Verdict {
  if (cases.some((c) => c.outcome === "unavailable")) return "unavailable";
  if (cases.some((c) => c.outcome === "error" || (c.kind === "baseline" && !c.ok))) return "error";
  if (cases.some((c) => c.expect === "violation" && !c.ok)) return "gap";
  if (cases.some((c) => c.expect === "pass" && !c.ok)) return "false-positive";
  if (!cases.some((c) => c.expect === "violation")) return "untested";
  return "caught";
}
