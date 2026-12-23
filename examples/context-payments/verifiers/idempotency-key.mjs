#!/usr/bin/env node
// PAY-005: every handler takes an idempotencyKey. Exit: 0 pass, 1 violation, 2 error.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) process.exit(2);
const missing = readdirSync(dir)
  .filter((n) => /\.(ts|js|mjs)$/.test(n))
  .filter((n) => !readFileSync(join(dir, n), "utf8").includes("idempotencyKey"));
for (const name of missing) console.log(`handler without idempotencyKey: ${name}`);
process.exit(missing.length > 0 ? 1 : 0);
