#!/usr/bin/env node
// CTX-003: an index links every Markdown file in its folder, and every link leads to a file.
// Usage: indexed-files.mjs <index file>...   Exit codes: 0 pass, 1 violation, 2 error.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const problems = [];
try {
  for (const index of process.argv.slice(2)) {
    const dir = dirname(index);
    const links = [...readFileSync(index, "utf8").matchAll(/\]\(([^)#\s]+)/g)].map((m) => m[1]).filter((link) => !/^[a-z]+:/i.test(link));
    const listed = new Set(links.map((link) => join(link)));
    for (const file of readdirSync(dir, { recursive: true })) {
      if (file.endsWith(".md") && file !== basename(index) && !listed.has(file)) problems.push(`${file}: not listed in ${basename(index)}`);
    }
    for (const link of links) if (!existsSync(join(dir, link))) problems.push(`${basename(index)}: links to ${link}, which does not exist`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
problems.forEach((p) => console.log(p));
process.exitCode = problems.length > 0 ? 1 : 0;
