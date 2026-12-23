#!/usr/bin/env node
// PAY-003 oracle: computeFee must agree with models/fee-table.json.
// Inputs: every bracket boundary (min-1, min, min+1, max, max+1) plus seeded random amounts.
// Random inputs alone almost never hit a boundary; that is where off-by-one bugs live.
// Exit: 0 pass, 1 violation, 2 error.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(join(here, "../models/fee-table.json"), "utf8"));
const target = process.argv[2];
if (!target) {
  console.error("usage: fee-table-oracle.mjs <fees-module>");
  process.exit(2);
}
let computeFee;
try {
  ({ computeFee } = await import(pathToFileURL(target).href));
} catch (error) {
  console.error(`cannot load ${target}: ${error.message}`);
  process.exit(2);
}
if (typeof computeFee !== "function") {
  console.error(`${target} does not export computeFee`);
  process.exit(2);
}

function expected(method, amount) {
  const row = table.rows.find((r) => r.method === method && amount >= r.min && (r.max === null || amount <= r.max));
  if (!row) throw new Error(`model has no row for ${method} ${amount}`);
  return row.flat ?? Math.round((amount * row.bps) / 10_000);
}

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seen = new Set();
const inputs = [];
const add = (method, amount) => {
  const key = `${method}:${amount}`;
  if (amount >= 0 && !seen.has(key)) seen.add(key) && inputs.push([method, amount]);
};
for (const r of table.rows) {
  for (const amount of [r.min - 1, r.min, r.min + 1, r.max, r.max === null ? null : r.max + 1]) {
    if (amount !== null) add(r.method, amount);
  }
}
const random = mulberry32(table.seed);
for (let i = 0; i < 1000; i++) {
  const r = table.rows[Math.floor(random() * table.rows.length)];
  add(r.method, Math.floor(random() * 5_000_000));
}

const failures = [];
for (const [method, amount] of inputs) {
  const want = expected(method, amount);
  const got = computeFee(method, amount);
  if (got !== want) failures.push(`${method} ${amount}: expected ${want}, got ${got}`);
}
for (const line of failures.slice(0, 5)) console.log(line);
if (failures.length > 5) console.log(`...and ${failures.length - 5} more`);
console.log(`${inputs.length} inputs checked, ${failures.length} disagreement(s)`);
process.exit(failures.length > 0 ? 1 : 0);
