import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { cli, context, rule, write } from "./helpers.ts";

describe("report --since", () => {
  test("shows what changed, and never calls a check that stopped running a fix", () => {
    const verifier = (run: string, extra = "") => `verifier: { kind: command, run: "${run} {target}"${extra} }`;
    const root = context({
      "tether.config.yaml": "repos: { app: ./app }\n",
      "app/counts.json": '{ "a": 5 }',
      "bad/x": "",
      "base.json": '{ "a": 5 }',
      "rules/1.md": rule("R-1", verifier("false")),
      "rules/2.md": rule("R-2", verifier("false")),
      "rules/3.md": rule("R-3", verifier("true")),
      "rules/4.md": rule("R-4", "verifier: { kind: ratchet, measure: 'cat {target}', paths: counts.json, baseline: base.json }"),
    });
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, "report", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(run("--format", "json", "--out", "r.json").status, 0);
    assert.match(run("--since", "r.json").stdout, /Nothing changed\./);

    write(root, {
      "rules/1.md": rule("R-1", `${verifier("true")}\nfixtures: { violating: bad }`),
      "rules/2.md": rule("R-2", verifier("false", ", requires: [no-such-tool-xyz]")),
      "rules/3.md": rule("R-3", verifier("false")),
      "rules/5.md": rule("R-5", "verifier: { kind: manual }"),
      "app/counts.json": '{ "a": 2 }',
      "base.json": '{ "a": 3 }',
    });
    const text = run("--since", "r.json").stdout;
    assert.match(text, /\| Violations \| 2 \| 1 \| -1 \|/);
    assert.match(text, /\| R-2 \| app \| violation \| unavailable \|/);
    // --out over the file being compared: it is read first.
    assert.equal(run("--since", "r.json", "--format", "json", "--out", "r.json").status, 0);
    const { changes } = JSON.parse(readFileSync(join(root, "r.json"), "utf8"));
    assert.deepEqual(changes.checks, [
      { rule: "R-1", repo: "app", from: "violation", to: "pass" },
      { rule: "R-2", repo: "app", from: "violation", to: "unavailable" },
      { rule: "R-3", repo: "app", from: "pass", to: "violation" },
      { rule: "R-5", repo: "app", from: null, to: "manual" },
    ]);
    assert.deepEqual(changes.gaps, [{ rule: "R-1", from: "untested", to: "gap" }, { rule: "R-5", from: null, to: "manual" }]);
    assert.deepEqual(changes.ratchets, [{ rule: "R-4", measured: { from: 5, to: 2 }, allowed: { from: 5, to: 3 } }]);
  });

  test("a file that is not a report, another schema or another command is a usage error", () => {
    const root = context({ "tether.config.yaml": "repos: {}\n", "x.json": "{}", "bad.json": "nope" });
    const status = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root }).status;
    for (const file of ["x.json", "bad.json", "missing.json"]) assert.equal(status("report", "--since", file), 2, file);
    assert.equal(status("report", "--format", "json", "--out", "r.json"), 0);
    writeFileSync(join(root, "r.json"), readFileSync(join(root, "r.json"), "utf8").replace('"schemaVersion": 1', '"schemaVersion": 9'));
    assert.equal(status("report", "--since", "r.json"), 2);
    assert.equal(status("check", "--since", "r.json"), 2);
  });
});
