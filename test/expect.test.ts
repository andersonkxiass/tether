import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { gaps } from "../src/gaps.ts";
import { lint } from "../src/lint.ts";
import { cli, context, load, rule, write } from "./helpers.ts";

describe("expect", () => {
  const files = (expect: string, run = "echo no audit call in {target}; exit 1") => ({
    "tether.config.yaml": "repos: { app: ./app }\n",
    "app/x": "",
    "bad/x": "",
    "other/x": "",
    "rules/r.md": rule("R-1", `verifier: { kind: command, run: ${JSON.stringify(run)} }\nfixtures: { violating: [bad, other] }\nexpect: ${expect}`),
  });

  test("a violation counts as a catch only with the expected text", async () => {
    const right = await load(context(files('{ bad: "no audit call" }')));
    const [caught] = await gaps(right.config, right.registry.rules);
    assert.equal(caught!.verdict, "caught");
    assert.deepEqual(caught!.cases.map((c) => [c.source, c.signal, c.ok]), [["bad", "no audit call", true], ["other", undefined, true]]);

    const wrong = context(files('{ bad: "fee is wrong" }'));
    const [gap] = await gaps((await load(wrong)).config, (await load(wrong)).registry.rules);
    assert.equal(gap!.verdict, "gap");
    assert.deepEqual(gap!.cases.map((c) => [c.outcome, c.ok]), [["violation", false], ["violation", true]]);
    const shown = spawnSync(process.execPath, [cli, "gaps"], { cwd: wrong, encoding: "utf8" });
    assert.equal(shown.status, 1);
    assert.match(shown.stdout, /bad: violation {2}<- without the expected text: "fee is wrong"/);
  });

  test("the text is found in long output even where the report drops the middle, and in stderr", async () => {
    const long = `node -e 'const l="x".repeat(99)+"\\n"; process.stderr.write(l.repeat(2000)+"NEEDLE\\n"+l.repeat(2000)); process.exitCode=1' {target}`;
    const { config, registry } = await load(context(files("{ bad: NEEDLE }", long)));
    const [item] = await gaps(config, registry.rules);
    assert.equal(item!.verdict, "caught");
    assert.doesNotMatch(item!.cases[0]!.detail, /NEEDLE/);
  });

  test("lint rejects an expect for something that is not a violating case", async () => {
    const { config, registry } = await load(context(files("{ app: x }")));
    assert.deepEqual(lint(config, registry).filter((i) => i.severity === "error").map((i) => i.message), ["R-1: expect names app, which is not a violating fixture or mutant of this rule"]);
  });

  test("guard reports an expect that was dropped or changed, not one that was added", () => {
    const root = context(files("{ bad: audit }"));
    const git = (...args: string[]) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root }).status, 0);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "i");
    const found = (expect: string) => {
      write(root, files(expect));
      return JSON.parse(spawnSync(process.execPath, [cli, "guard", "--json"], { cwd: root, encoding: "utf8" }).stdout).losses.map((l: { kind: string }) => l.kind);
    };
    assert.deepEqual(found("{ bad: audit, other: audit }"), []);
    assert.deepEqual(found("{ other: audit }"), ["expect"]);
    assert.deepEqual(found("{ bad: a }"), ["expect"]);
  });
});
