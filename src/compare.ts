import { readFileSync } from "node:fs";
import type { Report } from "./report.ts";

interface Span<T> {
  from: T;
  to: T;
}

/** What is different between two reports. `null` means the rule, or the number, was not there. */
export interface Changes {
  since: { date: string; context: Report["provenance"]["context"] };
  numbers: Array<{ name: string } & Span<number>>;
  /** Rule and repo pairs whose check outcome changed. "unavailable" after "violation" is not a fix. */
  checks: Array<{ rule: string; repo: string } & Span<string | null>>;
  gaps: Array<{ rule: string } & Span<string | null>>;
  ratchets: Array<{ rule: string; measured: Span<number | null>; allowed: Span<number | null> }>;
}

/** Reads a report that `tether report --format json` wrote. Throws when it is something else. */
export function readReport(file: string, schemaVersion: number): Report {
  let data: Report & { schemaVersion?: unknown };
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`cannot read the report ${file}: ${(error as Error).message}`);
  }
  const isReport = data && Array.isArray(data.check) && Array.isArray(data.gaps) && Array.isArray(data.ratchets) && data.coverage?.total && data.provenance?.context;
  if (!isReport) throw new Error(`${file} is not a report: save one with tether report --format json --out <file>`);
  if (data.schemaVersion !== schemaVersion) throw new Error(`${file} has schemaVersion ${String(data.schemaVersion)}, and this tether reads ${schemaVersion}`);
  return data;
}

export function compare(before: Report, now: Report): Changes {
  const count = (r: Report, outcome: string) => r.check.filter((i) => i.outcome === outcome).length;
  const number = (name: string, of: (r: Report) => number) => ({ name, from: of(before), to: of(now) });
  const checks = pair(before.check, now.check, (i) => `${i.rule} ${i.repo}`);
  const gaps = pair(before.gaps, now.gaps, (i) => i.rule);
  const ratchets = pair(before.ratchets, now.ratchets, (i) => i.rule);
  return {
    since: { date: before.date, context: before.provenance.context },
    numbers: [
      number("Active rules", (r) => r.coverage.total.active),
      number("Rules enforced by a verifier", (r) => r.coverage.total.executable),
      number("Rules with a proven verifier", (r) => r.coverage.total.proven),
      number("Violations", (r) => count(r, "violation")),
      number("Checks that did not run", (r) => count(r, "unavailable") + count(r, "error") + count(r, "skipped")),
    ],
    checks: checks
      .map(([a, b]) => ({ rule: (b ?? a)!.rule, repo: (b ?? a)!.repo, from: a?.outcome ?? null, to: b?.outcome ?? null }))
      .filter((c) => c.from !== c.to),
    gaps: gaps.map(([a, b]) => ({ rule: (b ?? a)!.rule, from: a?.verdict ?? null, to: b?.verdict ?? null })).filter((c) => c.from !== c.to),
    ratchets: ratchets
      .map(([a, b]) => ({
        rule: (b ?? a)!.rule,
        measured: { from: a?.measured ?? null, to: b?.measured ?? null },
        allowed: { from: a?.allowed ?? null, to: b?.allowed ?? null },
      }))
      .filter((c) => c.measured.from !== c.measured.to || c.allowed.from !== c.allowed.to),
  };
}

/** Matches items of two lists by key, sorted by key; one side is undefined when only the other has it. */
function pair<T>(before: T[], now: T[], key: (item: T) => string): Array<[T | undefined, T | undefined]> {
  const a = new Map(before.map((item) => [key(item), item]));
  const b = new Map(now.map((item) => [key(item), item]));
  return [...new Set([...a.keys(), ...b.keys()])].sort().map((k) => [a.get(k), b.get(k)]);
}
