import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { z } from "zod";
import type { RunResult } from "./verifiers.ts";

/** The part of `semgrep scan --json` that decides the outcome. */
const report = z.object({
  results: z.array(z.object({ check_id: z.string(), path: z.string(), start: z.object({ line: z.number() }), extra: z.object({ message: z.string() }) })),
  errors: z.array(z.object({ message: z.string().optional(), path: z.string().optional() })),
  paths: z.object({ scanned: z.array(z.string()) }),
});

/**
 * Judges a scan by its report, not its exit code: Semgrep also exits 0 when it could not parse a file,
 * had no file to read, or found something under a `nosemgrep` comment, even with --disable-nosem.
 * Paths in the report are relative to `cwd`, and are shown relative to `checkedRoot`.
 */
export function judgeSemgrep(code: number | null, stdout: string, output: string, cwd: string, checkedRoot: string): RunResult {
  let data: z.output<typeof report>;
  try {
    data = report.parse(JSON.parse(stdout));
  } catch {
    return { outcome: "error", detail: `exit ${code ?? "signal"}, without a report that tether can read\n${output}`.trim() };
  }
  const shown = (path: string) => relative(checkedRoot, resolve(cwd, path));
  const findings = data.results.map((r) => {
    // Semgrep's own copy of the code needs a login.
    const source = lineOf(resolve(cwd, r.path), r.start.line);
    return `${shown(r.path)}:${r.start.line}: ${r.check_id.split(".").at(-1)}: ${r.extra.message}${source ? `\n  ${source}` : ""}`;
  });
  const problems = data.errors.map((e) => `not fully checked${e.path ? `: ${shown(e.path)}` : ""}: ${e.message ?? "no reason given"}`);
  const detail = [...findings, ...problems].join("\n");

  if (code !== 0 && code !== 1) return { outcome: "error", detail: `exit ${code ?? "signal"}\n${detail || output}`.trim() };
  if (findings.length > 0) return { outcome: "violation", detail };
  if (problems.length > 0) return { outcome: "error", detail };
  // 1 means findings, so without any the report and the exit code disagree.
  if (code === 1) return { outcome: "error", detail: `exit 1, but the report has no findings\n${output}`.trim() };
  if (data.paths.scanned.length === 0) return { outcome: "vacuous", detail: "Semgrep found no file to scan" };
  return { outcome: "pass", detail };
}

function lineOf(file: string, line: number): string | undefined {
  try {
    return readFileSync(file, "utf8").split("\n")[line - 1]?.trim();
  } catch {
    return undefined;
  }
}
