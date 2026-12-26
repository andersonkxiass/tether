#!/usr/bin/env node
// CTX-002: a plan with `status: shipped` lives in <plans>/archive and is linked from the decisions log.
// Usage: shipped-plans.mjs <plans dir> <decisions log>   Exit codes: 0 pass, 1 violation, 2 error.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

const [plans, log] = process.argv.slice(2);
const problems = [];
try {
  const logText = readFileSync(log, "utf8");
  for (const entry of readdirSync(plans, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = join(entry.parentPath, entry.name);
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
    if (!/^status:\s*shipped\s*$/m.test(frontmatter)) continue;
    const shown = relative(dirname(log), file).split(sep).join("/");
    if (relative(plans, file).split(sep)[0] !== "archive") problems.push(`${shown}: shipped, but not in the archive folder`);
    if (!logText.includes(`(${shown})`)) problems.push(`${shown}: shipped, but not linked from the decisions log`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
problems.forEach((p) => console.log(p));
process.exitCode = problems.length > 0 ? 1 : 0;
