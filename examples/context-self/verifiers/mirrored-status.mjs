#!/usr/bin/env node
// CTX-001: counts lines with a ticket key next to a status word, per Markdown file, as JSON.
// Usage: mirrored-status.mjs <dir>...   Paths in the output are relative to the current folder.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const TICKET = /\b[A-Z][A-Z0-9]+-\d+\b/;
const STATUS = /\b(to do|todo|in progress|in review|blocked|done|closed)\b/i;

const counts = {};
for (const dir of process.argv.slice(2)) {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const file = join(entry.parentPath, entry.name);
    const hits = readFileSync(file, "utf8").split("\n").filter((line) => TICKET.test(line) && STATUS.test(line)).length;
    if (hits > 0) counts[relative(process.cwd(), file)] = hits;
  }
}
console.log(JSON.stringify(counts));
