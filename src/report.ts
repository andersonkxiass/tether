import type { Changes } from "./compare.ts";
import { check, type CheckItem } from "./check.ts";
import type { Config } from "./config.ts";
import { coverage, percent, type CoverageRow } from "./coverage.ts";
import { gaps, type GapItem } from "./gaps.ts";
import { daysUntil } from "./lint.ts";
import { describe, provenance, type Provenance } from "./provenance.ts";
import { ratchet, type RatchetItem } from "./ratchet.ts";
import type { Issue, Registry } from "./registry.ts";

export interface Review {
  rule: string;
  title: string;
  owner: string;
  review_by: string;
  /** Negative when overdue. */
  days: number;
}

export interface Report {
  context: string;
  /** UTC day the reviews were judged against. */
  date: string;
  provenance: Provenance;
  coverage: { total: CoverageRow; byScope: CoverageRow[] };
  check: CheckItem[];
  gaps: GapItem[];
  ratchets: RatchetItem[];
  /** Active rules whose review is overdue or due within `review.warnDays`. */
  reviews: Review[];
  /** Rule files that could not be read: missing from every number above. */
  registryIssues: Issue[];
  /** With `--since`: what is different from an earlier report. */
  changes?: Changes;
}

/** Everything the other commands find, in one object. Runs every active rule's verifier; writes nothing. */
export async function report(config: Config, registry: Registry, today: Date = new Date()): Promise<Report> {
  const { rules } = registry;
  // One after the other: verifiers may share caches or ports in the same checkout.
  const checked = await check(config, rules);
  const judged = await gaps(config, rules);
  const ratchets = await ratchet(config, rules, { write: false });
  const reviews = rules
    .filter((rule) => rule.status === "active")
    .flatMap(({ id, title, owner, review_by }) => (review_by ? [{ rule: id, title, owner, review_by, days: daysUntil(review_by, today) }] : []))
    .filter((review) => review.days <= config.warnDays)
    .sort((a, b) => a.days - b.days || a.rule.localeCompare(b.rule));
  return {
    context: config.name,
    date: today.toISOString().slice(0, 10),
    provenance: await provenance(config, [...new Set(checked.map((item) => item.repo))]),
    coverage: coverage(rules, judged),
    check: checked,
    gaps: judged,
    ratchets,
    reviews,
    registryIssues: registry.issues,
  };
}

export function renderReport(r: Report): string {
  const { total } = r.coverage;
  const violations = r.check.filter((i) => i.outcome === "violation");
  const vacuous = r.check.filter((i) => i.outcome === "vacuous");
  const gapItems = r.gaps.filter((i) => i.verdict === "gap");
  const falsePositives = r.gaps.filter((i) => i.verdict === "false-positive");
  const untested = r.gaps.filter((i) => i.verdict === "untested");
  const overdue = r.reviews.filter((i) => i.days < 0);
  const notRun = [
    ...r.check.filter((i) => ["unavailable", "error", "skipped"].includes(i.outcome)).map((i) => [i.rule, `check in ${i.repo}`, i.outcome, i.detail]),
    ...r.gaps.filter((i) => i.verdict === "unavailable" || i.verdict === "error").map((i) => [i.rule, "gaps", i.verdict, i.cases.find((c) => !c.ok)?.detail ?? ""]),
    ...r.ratchets.filter((i) => ["unavailable", "error", "skipped"].includes(i.status)).map((i) => [i.rule, "ratchet", i.status, i.detail]),
  ];

  const lines = [`# Rule report: ${cell(r.context)}`, "", `${r.date} · context ${describe(r.provenance.context)}`, ""];
  for (const [repo, revision] of Object.entries(r.provenance.repos)) lines.push(`- ${cell(repo)}: ${describe(revision)}`);

  if (r.registryIssues.length > 0) {
    lines.push("", `**${r.registryIssues.length} error(s) in rule files.** Those rules are missing from every number below.`, "");
    for (const issue of r.registryIssues) lines.push(`- ${cell(issue.file)}: ${cell(issue.message)}`);
  }

  lines.push(
    ...section("Summary", ["", "Result"], [
      ["Rules enforced by a verifier", `${total.executable} of ${total.active} (${percent(total.executable, total.active)})`],
      ["Rules with a proven verifier", `${total.proven} of ${total.active} (${percent(total.proven, total.active)})`],
      ["Violations", String(violations.length)],
      ["Verifiers with a gap", String(gapItems.length)],
      ["Verifiers with a false positive", String(falsePositives.length)],
      ["Untested verifiers", String(untested.length)],
      ["Overdue reviews", String(overdue.length)],
      ["Checks that did not run", String(notRun.length)],
    ]),
  );
  if (notRun.length > 0) lines.push("", "Some checks did not run here, so these numbers are incomplete: see [Did not run](#did-not-run).");

  if (r.changes) lines.push(...renderChanges(r.changes));

  lines.push(
    ...section(
      "Coverage by repo",
      ["Repo", "Active", "Enforced", "Proven", "Manual"],
      r.coverage.byScope.map((s) => [s.scope, String(s.active), percent(s.executable, s.active), percent(s.proven, s.active), String(s.manual)]),
    ),
    ...section("Violations", ["Rule", "Repo", "Owner", "Title"], violations.map((i) => [i.rule, i.repo, i.owner, i.title])),
    ...section("Did not run", ["Rule", "Where", "Outcome", "Why"], notRun),
    ...section("Checked nothing", ["Rule", "Repo", "Title"], vacuous.map((i) => [i.rule, i.repo, i.title])),
    ...section(
      "Verifiers to fix or prove",
      ["Rule", "Verdict", "Title"],
      [...gapItems, ...falsePositives, ...untested].map((i) => [i.rule, i.verdict, i.title]),
    ),
    ...section(
      "Ratchets",
      ["Rule", "Status", "Now", "Allowed", "Title"],
      r.ratchets.map((i) => [i.rule, i.status, String(i.measured ?? "—"), String(i.allowed ?? "—"), i.title]),
    ),
    ...section(
      "Reviews",
      ["Rule", "Due", "", "Owner", "Title"],
      r.reviews.map((i) => [i.rule, i.review_by, i.days < 0 ? `${-i.days} day(s) overdue` : `in ${i.days} day(s)`, i.owner, i.title]),
    ),
  );
  return `${lines.join("\n")}\n`;
}

function renderChanges(c: Changes): string[] {
  const lines = ["", `## Since ${cell(c.since.date)}`, "", `Compared with context ${describe(c.since.context)}.`];
  const moved = c.numbers.filter((n) => n.from !== n.to);
  if (moved.length + c.checks.length + c.gaps.length + c.ratchets.length === 0) return [...lines, "", "Nothing changed."];
  const span = (from: number | null, to: number | null) => [String(from ?? "—"), String(to ?? "—")];
  const table = (title: string, head: string[], rows: string[][]) => section(title, head, rows).map((line) => line.replace(/^## /, "### "));
  return [
    ...lines,
    ...table("Numbers", ["", "Before", "Now", "Change"], moved.map((n) => [n.name, ...span(n.from, n.to), `${n.to > n.from ? "+" : ""}${n.to - n.from}`])),
    ...table("Checks", ["Rule", "Repo", "Before", "Now"], c.checks.map((i) => [i.rule, i.repo, i.from ?? "—", i.to ?? "—"])),
    ...table("Verifiers", ["Rule", "Before", "Now"], c.gaps.map((i) => [i.rule, i.from ?? "—", i.to ?? "—"])),
    ...table(
      "Ratchet totals",
      ["Rule", "Measured before", "Now", "Allowed before", "Now"],
      c.ratchets.map((i) => [i.rule, ...span(i.measured.from, i.measured.to), ...span(i.allowed.from, i.allowed.to)]),
    ),
  ];
}

/** A heading and a table, or nothing when there are no rows. */
function section(title: string, head: string[], rows: string[][]): string[] {
  if (rows.length === 0) return [];
  const row = (cells: string[]) => `| ${cells.map(cell).join(" | ")} |`;
  return ["", `## ${title}`, "", row(head), `|${head.map(() => "---").join("|")}|`, ...rows.map(row)];
}

/** Text from rules and verifiers as one line of literal Markdown: it cannot break the table or add markup. */
function cell(text: string): string {
  return text.trim().split("\n")[0]!.replace(/[\\|`*_<>[\]]/g, "\\$&");
}
