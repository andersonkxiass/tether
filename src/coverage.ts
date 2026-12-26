import type { GapItem } from "./gaps.ts";
import type { Rule } from "./registry.ts";

export interface CoverageRow {
  scope: string;
  active: number;
  /** Rules with a verifier that runs (not manual). */
  executable: number;
  /** Executable rules whose verifier passed `gaps`: it caught every violating case and flagged no conforming one. */
  proven: number;
  /** Executable rules `gaps` could not judge here (verifier unavailable or crashed). Not counted as proven. */
  unjudged: number;
  manual: number;
}

/** How much of the documented policy is enforced by something that runs, and proven by the `gaps` results given. */
export function coverage(rules: Rule[], judged: GapItem[]): { total: CoverageRow; byScope: CoverageRow[] } {
  const verdicts = new Map(judged.map((item) => [item.rule, item.verdict]));
  const total = emptyRow("all");
  const byScope = new Map<string, CoverageRow>();
  for (const rule of rules) {
    if (rule.status !== "active") continue;
    const rows = [total, ...rule.scope.map((scope) => byScope.get(scope) ?? byScope.set(scope, emptyRow(scope)).get(scope)!)];
    for (const row of rows) {
      row.active += 1;
      if (rule.verifier.kind === "manual") row.manual += 1;
      else {
        row.executable += 1;
        const verdict = verdicts.get(rule.id);
        if (verdict === "caught") row.proven += 1;
        if (verdict === "unavailable" || verdict === "error") row.unjudged += 1;
      }
    }
  }
  return { total, byScope: [...byScope.values()].sort((a, b) => a.scope.localeCompare(b.scope)) };
}

function emptyRow(scope: string): CoverageRow {
  return { scope, active: 0, executable: 0, proven: 0, unjudged: 0, manual: 0 };
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? "—" : `${Math.round((part / whole) * 100)}%`;
}
