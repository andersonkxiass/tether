import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSemgrep } from "../src/semgrep.ts";

const scan = (skipped?: Array<{ path: string; reason: string }>) =>
  judgeSemgrep(0, JSON.stringify({ results: [], errors: [], paths: { scanned: ["/app/ok.js"], ...(skipped ? { skipped } : {}) } }), "", "/ctx", "/app");

test("a file over Semgrep's size limit is listed", () => {
  const result = scan([{ path: "/app/src/big.js", reason: "exceeded_size_limit" }]);
  assert.equal(result.outcome, "pass");
  assert.deepEqual(result.skipped, [{ path: "src/big.js", reason: "exceeded_size_limit" }]);
  assert.match(result.hint ?? "", /^1 file not checked.*src\/big\.js \(too large\)$/);
});

test("a long list is cut in the text and whole in the data", () => {
  const result = scan(Array.from({ length: 40 }, (_, i) => ({ path: `/app/tests/${i}.js`, reason: "semgrepignore_patterns_match" })));
  assert.equal(result.skipped?.length, 40);
  assert.match(result.hint ?? "", /^40 files not checked/);
  assert.match(result.hint ?? "", /and 35 more$/);
});

test("a report without a skipped list is still read", () => {
  const result = scan();
  assert.equal(result.outcome, "pass");
  assert.equal(result.skipped, undefined);
});
