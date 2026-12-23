#!/usr/bin/env node
// PAY-001: every exported handle* function's module must call audit(...).
// A text check keeps the example dependency-free; a real repo would use Semgrep or ast-grep.
// Exit: 0 pass, 1 violation, 2 error.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error("usage: handlers-audit.mjs <handlers-dir>...");
  process.exit(2);
}
const missing = [];
for (const dir of dirs) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    console.error(`cannot read ${dir}: ${error.message}`);
    process.exit(2);
  }
  for (const name of names.filter((n) => /\.(ts|mts|js|mjs)$/.test(n)).sort()) {
    const source = readFileSync(join(dir, name), "utf8");
    if (/export\s+(async\s+)?function\s+handle/.test(source) && !/\baudit\s*\(/.test(source)) missing.push(name);
  }
}
for (const name of missing) console.log(`handler without audit(): ${name}`);
process.exit(missing.length > 0 ? 1 : 0);
