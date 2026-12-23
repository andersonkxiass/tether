import { isProvable } from "./lint.ts";
import type { Rule } from "./registry.ts";

export interface CoverageRow {
  scope: string;
  active: number;
  /** Rules with a verifier that runs (not manual). */
  executable: number;
  /** Executable rules with at least one violating fixture or mutant. */
  proven: number;
  manual: number;
}

/** Static coverage: how much of the documented policy is enforced by something that runs. */
export function coverage(rules: Rule[]): { total: CoverageRow; byScope: CoverageRow[] } {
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
        if (isProvable(rule)) row.proven += 1;
      }
    }
  }
  return { total, byScope: [...byScope.values()].sort((a, b) => a.scope.localeCompare(b.scope)) };
}

function emptyRow(scope: string): CoverageRow {
  return { scope, active: 0, executable: 0, proven: 0, manual: 0 };
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? "—" : `${Math.round((part / whole) * 100)}%`;
}
