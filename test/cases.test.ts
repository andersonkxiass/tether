import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type CaseFile, mismatch, missingTools, readCases, runCase, validate } from "./case-runner.ts";

const folder = resolve(dirname(fileURLToPath(import.meta.url)), "../cases");

describe("cases", { concurrency: Math.max(2, Math.floor(availableParallelism() / 2)) }, () => {
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".yaml")).sort()) {
    const file = readCases(join(folder, name));
    for (const item of file.cases) {
      const missing = missingTools(item);
      test(`${name}: ${item.name}`, { skip: missing.length > 0 && `needs ${missing.join(", ")}` }, () => runCase(file.files ?? {}, item));
    }
  }
});

describe("the case runner notices", () => {
  // A stand-in for tether: prints its arguments after the first, which is its exit code.
  const say = ["sh", "-c", 'code=$1; shift; echo "$*"; exit $code', "say"];
  const run = (step: object, before: object[] = []) => runCase({}, { name: "x", steps: [...before, step] as CaseFile["cases"][number]["steps"] }, say);
  const file = (step: object, extra: object = {}) => ({ about: "x", cases: [{ name: "x", steps: [step], ...extra }] }) as unknown as CaseFile;

  test("a wrong exit code, text or JSON", async () => {
    await run({ run: '0 {"a":1}', exit: 0, stdout: { contains: "a", lacks: "b" }, json: { a: 1 } });
    await assert.rejects(run({ run: "1 a", exit: 0 }), /exit code/);
    await assert.rejects(run({ run: "0 a", exit: 0, stdout: "b" }), /stdout of/);
    await assert.rejects(run({ run: "0 a", exit: 0, stdout: { contains: "b" } }), /no "b"/);
    await assert.rejects(run({ run: "0 a", exit: 0, stdout: { lacks: "a" } }), /should not be/);
    await assert.rejects(run({ run: "0 a", exit: 0, stderr: { contains: "a" } }), /stderr of/);
    await assert.rejects(run({ run: "0 a", exit: 0, json: {} }), /not JSON/);
    await assert.rejects(run({ run: '0 {"a":1}', exit: 0, json: { a: 2 } }), /json\.a: expected 2, got 1/);
  });

  test("files left in the temp folder", async () => {
    await assert.rejects(runCase({}, { name: "x", steps: [{ run: "x", exit: 0 }] }, ["sh", "-c", "touch $TMPDIR/left"]), /left files/);
  });

  test("an edit that changes nothing, a file that is not there and a name nobody saved", async () => {
    const ok = { run: "0", exit: 0 };
    await assert.rejects(run(ok, [{ write: { a: "x x" } }, { edit: { a: { x: "y" } } }]), /exactly once/);
    await assert.rejects(run(ok, [{ write: { a: null } }]), /not there/);
    await assert.rejects(run({ run: "0 ${nobody}", exit: 0 }), /nothing is saved/);
  });

  test("a case that is written wrong", () => {
    validate(file({ run: "x", exit: 0 }), "f");
    for (const [bad, message] of [
      [file({ run: "x" }), /needs an exit code/],
      [file({ run: "x", exit: 0, stdot: "x" }), /unknown key "stdot"/],
      [file({ run: "x", exit: 0, stdout: { contain: "x" } }), /unknown key "contain"/],
      [file({ run: "x", exit: 0, stdout: { contains: "" } }), /take text/],
      [file({ run: "x", exit: 0, git: "x" }), /exactly one of/],
      [file({ write: {} }), /runs nothing/],
      [file({ run: "x", exit: 0 }, { stps: [] }), /unknown key "stps"/],
    ] as Array<[CaseFile, RegExp]>)
      assert.throws(() => validate(bad, "f"), message);
  });

  test("JSON that differs, but not new fields", () => {
    const same: Array<[unknown, unknown]> = [
      [{ a: 1 }, { a: 1, b: 2 }],
      [{ a: { $absent: true } }, {}],
      [{ $contains: ["a", "b"] }, "abc"],
      [{ $unordered: [1, 2] }, [2, 1]],
      [{ $some: [2] }, [1, 2]],
      [{ $only: { a: 1 } }, { a: 1 }],
    ];
    const different: Array<[unknown, unknown]> = [
      [{ a: null }, {}],
      [{ a: { $absent: true } }, { a: null }],
      [[1], [1, 2]],
      [[1, 2], [2, 1]],
      [[], {}],
      [{}, []],
      [1, "1"],
      [{ $contains: "z" }, "abc"],
      [{ $lacks: "a" }, "abc"],
      [{ $lacks: "a" }, undefined],
      [{ $unordered: [1, 1] }, [1, 2]],
      [{ $unordered: [1] }, [1, 2]],
      [{ $some: [3] }, [1, 2]],
      [{ $only: { a: 1 } }, { a: 1, b: 2 }],
    ];
    for (const [expected, actual] of same) assert.equal(mismatch(expected, actual), undefined);
    for (const [expected, actual] of different) assert.ok(mismatch(expected, actual), `${JSON.stringify(expected)} matched ${JSON.stringify(actual)}`);
    assert.throws(() => mismatch({ $contain: "a" }, "a"), /unknown matcher/);
  });
});
