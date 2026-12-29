// Prints how many failed charges were retried and the share that was recovered.
// The folder holds totals.json, written by an export job: totals only, no customer rows.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { retried, recovered } = JSON.parse(readFileSync(join(process.argv[2], "totals.json"), "utf8"));
if (!(retried >= 0 && recovered >= 0 && recovered <= retried)) {
  console.error("totals.json does not add up");
  process.exit(2);
}
// Not rounded: 19.9 must not become 20.
console.log(JSON.stringify({ retried_charges: retried, recovered_pct: retried === 0 ? 0 : (recovered / retried) * 100 }));
