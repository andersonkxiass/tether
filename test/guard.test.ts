import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { loadDecisions } from "../src/decisions.ts";
import { loadDocs } from "../src/docs.ts";
import { guard } from "../src/guard.ts";
import { loadRegistry } from "../src/registry.ts";

const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../src/cli.ts");
const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Files = Record<string, string | null>;
function write(root: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    if (content === null) rmSync(file, { recursive: true });
    else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
}
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function commit(cwd: string): void {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "c");
}
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });

const ruleOne = (extra = "") => `---
id: R-1
title: no BAD
owner: t
status: active
review_by: 2099-01-01
scope: [app, web]
watch: ["src/**"]
verifier: { kind: command, run: "node verifiers/check.mjs {target}", paths: a.txt }
fixtures: { violating: fixtures/bad, conforming: fixtures/good }
mutants: [mutants/a.patch]
${extra}---
Why.
`;
const ratchetRule = `---
id: R-2
title: debt
owner: t
status: active
scope: [app]
verifier: { kind: ratchet, measure: "cat {target}", baseline: base.json, paths: counts.json }
---
`;
const FILES: Files = {
  "tether.config.yaml": "repos: { app: ./app, web: ./web }\nprotect: ['.github/**']\n",
  "rules/1.md": ruleOne(),
  "rules/2.md": ratchetRule,
  "verifiers/check.mjs": 'import { word } from "./lib.mjs";\nimport { readFileSync } from "node:fs";\nprocess.exit(readFileSync(process.argv[2], "utf8").includes(word) ? 1 : 0);\n',
  "verifiers/lib.mjs": 'import { readFileSync } from "node:fs";\nexport const word = JSON.parse(readFileSync(new URL("../models/word.json", import.meta.url), "utf8"));\n',
  "models/word.json": '"BAD"',
  "fixtures/bad/a.txt": "BAD\n",
  "fixtures/good/a.txt": "ok\n",
  "mutants/a.patch": "patch\n",
  "base.json": '{ "x": 5 }',
  ".github/ci.yml": "run: tether check\n",
  "notes.md": "prose\n",
  "app/a.txt": "ok\n",
  "app/counts.json": '{ "x": 5 }',
  "web/a.txt": "ok\n",
};

function contextRepo(files: Files = FILES): string {
  const root = mkdtempSync(join(tmpdir(), "tether-guard-"));
  temps.push(root);
  write(root, files);
  git(root, "init", "-q", "-b", "main");
  commit(root);
  return root;
}
function losses(root: string, ...args: string[]): string[] {
  const result = run(root, "guard", "--json", ...args);
  assert.notEqual(result.stdout, "", result.stderr);
  const found = JSON.parse(result.stdout).losses as Array<{ rule: string | null; decision?: string; kind: string; message: string }>;
  assert.equal(result.status, found.length > 0 ? 1 : 0);
  return found.map((l) => `${l.rule ?? l.decision ?? null} ${l.kind} ${l.message}`).sort();
}

describe("guard", { concurrency: 4 }, () => {
  const cases: Array<[string, Files, string[]]> = [
    [
      "additions, prose, titles and a lower baseline are fine",
      {
        "rules/1.md": ruleOne().replace("title: no BAD", "title: Never BAD").replace("[mutants/a.patch]", "[mutants/a.patch, mutants/b.patch]"),
        "mutants/b.patch": "more\n",
        "rules/3.md": ratchetRule.replace("R-2", "R-3"),
        "base.json": '{ "x": 4 }',
        "notes.md": "new prose\n",
        "app/a.txt": "BAD\n",
      },
      [],
    ],
    ["a rule removed", { "rules/1.md": null, "verifiers/check.mjs": null }, ["R-1 rule the rule was removed"]],
    ["a rule deactivated", { "rules/1.md": ruleOne().replace("status: active", "status: draft") }, ["R-1 rule status went from active to draft"]],
    ["a rule made invalid", { "rules/1.md": ruleOne("typo: 1\n") }, ["R-1 rule rules/1.md is no longer a valid rule"]],
    [
      "fields loosened",
      {
        "rules/1.md": ruleOne()
          .replace("[app, web]", "[app]")
          .replace("node verifiers/check.mjs {target}", "true {target}")
          .replace('["src/**"]', '["src/a/**"]')
          .replace("review_by: 2099-01-01\n", "")
          .replace("violating: fixtures/bad, ", "")
          .replace("mutants: [mutants/a.patch]\n", ""),
      },
      [
        "R-1 fixture violating fixture no longer listed: fixtures/bad",
        "R-1 mutant mutant no longer listed: mutants/a.patch",
        "R-1 review no longer has a review date",
        "R-1 scope no longer applies to web",
        "R-1 verifier the verifier definition changed",
        "R-1 watch watches different files, so check --changed may skip it",
      ],
    ],
    [
      "files behind a rule: the verifier, what it imports and reads, fixtures and mutants",
      {
        "verifiers/check.mjs": "process.exit(0);\n",
        "verifiers/lib.mjs": "export const word = 'x';\n",
        "models/word.json": '"WORSE"',
        "fixtures/bad/a.txt": "BAD BAD\n",
        "fixtures/good/b.txt": "new\n",
        "mutants/a.patch": null,
      },
      [
        "R-1 file changed: fixtures/bad/a.txt",
        "R-1 file changed: models/word.json",
        "R-1 file changed: verifiers/check.mjs",
        "R-1 file changed: verifiers/lib.mjs",
        "R-1 file deleted: mutants/a.patch",
        "R-1 fixture file added to the conforming fixture: fixtures/good/b.txt",
      ],
    ],
    ["a baseline raised or given a new key", { "base.json": '{ "x": 6, "y": 1 }' }, ["R-2 baseline x went up from 5 to 6", "R-2 baseline y went up from 0 to 1"]],
    [
      "config: a repo moved, protect dropped, a protected file changed",
      { "tether.config.yaml": "repos: { app: ./app, web: ./app }\n", ".github/ci.yml": "run: true\n" },
      ["null config protect no longer covers .github/**", "null config repo web points somewhere else", "null file changed: .github/ci.yml"],
    ],
  ];
  for (const [name, change, expected] of cases) {
    test(name, () => {
      const root = contextRepo();
      write(root, change);
      assert.deepEqual(losses(root), expected);
    });
  }

  test("one edit to a file that many rules use is one line of text, and one loss per rule in JSON", () => {
    const root = contextRepo({ ...FILES, "rules/3.md": ruleOne().replace("id: R-1", "id: R-3") });
    write(root, { "verifiers/lib.mjs": "export const word = 'x';\n" });
    assert.deepEqual(losses(root), ["R-1 file changed: verifiers/lib.mjs", "R-3 file changed: verifiers/lib.mjs"]);
    const text = run(root, "guard").stdout;
    assert.match(text, /^file +R-1, R-3: changed: verifiers\/lib\.mjs\n\n1 finding\(s\)/);
  });

  test("--base compares with where the branch started, and leaves the checkout and temp folder clean", () => {
    const root = contextRepo();
    git(root, "checkout", "-qb", "work");
    write(root, { "verifiers/check.mjs": "process.exit(0);\n" });
    commit(root);
    git(root, "checkout", "-q", "main");
    write(root, { "rules/9.md": ratchetRule.replace("R-2", "R-9") });
    commit(root);
    git(root, "checkout", "-q", "work");
    const tmp = mkdtempSync(join(tmpdir(), "tether-guard-tmp-"));
    temps.push(tmp);
    const result = spawnSync(process.execPath, [cli, "guard", "--base", "main"], { cwd: root, encoding: "utf8", env: { ...process.env, TMPDIR: tmp } });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /R-1: changed: verifiers\/check\.mjs/);
    assert.doesNotMatch(result.stdout, /R-9/);
    assert.deepEqual(readdirSync(tmp), []);
    assert.equal(git(root, "status", "--porcelain"), "");
    assert.deepEqual(losses(root), [], "nothing uncommitted: clean against HEAD");
  });

  test("a context in a subfolder, and refs that cannot be read", () => {
    const root = contextRepo(Object.fromEntries(Object.entries(FILES).map(([path, text]) => [`ctx/${path}`, text])));
    write(root, { "ctx/base.json": '{ "x": 9 }' });
    assert.deepEqual(losses(join(root, "ctx")), ["R-2 baseline x went up from 5 to 9"]);
    assert.equal(run(join(root, "ctx"), "guard", "--base", "nope").status, 2);
    const plain = mkdtempSync(join(tmpdir(), "tether-guard-"));
    temps.push(plain);
    write(plain, FILES);
    assert.equal(run(plain, "guard").status, 2);
  });
});

const decision = (extra = "") => `---
id: DEC-1
title: secret-title
owner: t
status: accepted
assumptions:
  - id: rate
    claim: secret-claim
    measure: node measures/rate.mjs {target}
    data: data/rate
    needs: { n: { min: 4711 } }
    holds: { pct: { min: 4712 }, days: { max: 4713 } }
    judge_from: 2027-03-01
    review_by: 2027-06-30
    fixtures: { broken: fixtures/rate/broken, holding: fixtures/rate/holding }
  - id: ask
    claim: secret-claim
    how: ask support
    review_by: 2027-04-30
${extra}---
Why.
`;
const other = (id: string, status: string, rest = "assumptions: [{ id: a, claim: c, how: h, review_by: 2027-01-01 }]") =>
  `---\nid: ${id}\ntitle: t\nowner: t\nstatus: ${status}\n${rest}\n---\n`;
const DECISIONS: Files = {
  "tether.config.yaml": "decisions: decisions/*.md\n",
  "decisions/1.md": decision(),
  "decisions/9.md": other("DEC-9", "draft"),
  "measures/rate.mjs": 'import "./lib.mjs";\n',
  "measures/lib.mjs": "1;\n",
  "fixtures/rate/broken/t.json": "{}",
  "fixtures/rate/holding/t.json": "{}",
  "data/rate/t.json": "{}",
};

describe("guard: decisions", () => {
  /** In process and without git, which the tests above cover: a run of the CLI per case is slow. */
  const side = async (files: Files) => {
    const root = mkdtempSync(join(tmpdir(), "tether-guard-"));
    temps.push(root);
    write(root, Object.fromEntries(Object.entries(files).filter(([, text]) => text !== null)));
    const config = loadConfig({ cwd: root });
    return { config, registry: await loadRegistry(config), docs: (await loadDocs(config)).docs, decisions: await loadDecisions(config) };
  };
  const swap = (...pairs: Array<[string, string]>): Files => {
    let text = decision();
    for (const [from, to] of pairs) {
      assert.ok(text.includes(from), from);
      text = text.replace(from, to);
    }
    return { "decisions/1.md": text };
  };
  const superseded = (by: string) => swap(["status: accepted", `status: superseded${by && `\nreplaced_by: ${by}`}`]);
  const cases: Array<[string, Files, string[]]> = [
    [
      "stricter bounds, earlier dates, claims, prose, data, drafts, additions and a moved file are fine",
      {
        "decisions/1.md": null,
        "decisions/moved.md": swap(
          ["min: 4712", "min: 5000, max: 9000"],
          ["max: 4713 }", "max: 9 }, extra: { min: 1 }"],
          ["2027-03-01", "2027-02-01"],
          ["2027-06-30", "2027-06-01"],
          ["secret-claim", "another"],
          ["Why.", "Because."],
        )["decisions/1.md"]!,
        "decisions/9.md": null,
        "decisions/10.md": other("DEC-10", "accepted"),
        "data/rate/t.json": '{ "new": 1 }',
      },
      [],
    ],
    ["removed", { "decisions/1.md": null }, ["DEC-1 decision the decision was removed, or the config no longer finds it"]],
    ["dropped from the config", { "tether.config.yaml": "repos: {}\n" }, ["DEC-1 decision the decision was removed, or the config no longer finds it"]],
    ["made invalid", swap(["claim: secret-claim", "clam: x"]), ["DEC-1 decision tether can no longer read a decision in decisions/1.md"]],
    ["without its assumptions field", { "decisions/1.md": "---\nid: DEC-1\n---\n" }, ["DEC-1 decision tether can no longer read a decision in decisions/1.md"]],
    ["back to draft", swap(["status: accepted", "status: draft"]), ["DEC-1 decision status went from accepted to draft"]],
    ["superseded by nothing", superseded(""), ["DEC-1 decision superseded, but no decision replaces it"]],
    ["superseded by itself", superseded("DEC-1"), ["DEC-1 decision superseded by DEC-1, which is not another decision"]],
    ["superseded by a draft", superseded("DEC-9"), ["DEC-1 decision superseded by DEC-9, which is still a draft"]],
    [
      "superseded by one with no assumptions",
      { ...superseded("DEC-2"), "decisions/2.md": other("DEC-2", "accepted", "assumptions: []") },
      ["DEC-1 decision superseded by DEC-2, which has no assumptions"],
    ],
    [
      "superseded, through a chain that ends in an accepted decision",
      { ...superseded("DEC-2"), "decisions/2.md": other("DEC-2", "superseded", "replaced_by: DEC-3\nassumptions: []"), "decisions/3.md": other("DEC-3", "accepted") },
      [],
    ],
    [
      "superseded in a circle",
      { ...superseded("DEC-2"), "decisions/2.md": other("DEC-2", "superseded", "replaced_by: DEC-1\nassumptions: []") },
      ["DEC-1 decision superseded by DEC-1, which is not another decision"],
    ],
    [
      "bounds and dates loosened",
      swap(["min: 4711", "min: 9"], ["min: 4712", "min: 4711"], ["max: 4713", "max: 4714"], ["2027-03-01", "2027-03-02"], ["2027-06-30", "2027-07-01"], ["2027-04-30", "2028-04-30"]),
      [
        "DEC-1/ask review review_by moved from 2027-04-30 to 2028-04-30",
        "DEC-1/rate review judge_from moved from 2027-03-01 to 2027-03-02",
        "DEC-1/rate review review_by moved from 2027-06-30 to 2027-07-01",
        "DEC-1/rate threshold holds accepts a higher days",
        "DEC-1/rate threshold holds accepts a lower pct",
        "DEC-1/rate threshold needs changed for n",
      ],
    ],
    [
      "a bound swapped for the other side, and a number dropped",
      swap(["{ pct: { min: 4712 }, days: { max: 4713 } }", "{ pct: { max: 4712 } }"], ["needs: { n: { min: 4711 } }", "needs: { m: { min: 1 } }"]),
      ["DEC-1/rate threshold holds accepts a lower pct", "DEC-1/rate threshold holds no longer looks at days", "DEC-1/rate threshold needs changed for m", "DEC-1/rate threshold needs changed for n"],
    ],
    ["an assumption renamed", swap(["id: rate", "id: rates"]), ["DEC-1/rate assumption the assumption was removed"]],
    [
      "measured another way",
      swap(["rate.mjs {target}", "rate.mjs {target} --x\n    available_if: 'true'"], ["data: data/rate", "data: data/other"], ["how: ask support", "how: guess"]),
      ["DEC-1/ask measure how changed", "DEC-1/rate measure available_if changed", "DEC-1/rate measure data changed", "DEC-1/rate measure measure changed"],
    ],
    [
      "left to a person",
      { "decisions/1.md": decision().replace(/    measure: [^]*?    review_by/, "    how: look\n    review_by").replace(/    fixtures: .*\n/, "") },
      ["DEC-1/rate measure no longer measured: left to a person"],
    ],
    [
      "the files behind it: the measure, what it imports, and fixtures",
      { "measures/lib.mjs": "2;\n", "measures/rate.mjs": null, "fixtures/rate/broken/t.json": "[]", "fixtures/rate/holding/u.json": "{}" },
      [
        "DEC-1/rate file changed: fixtures/rate/broken/t.json",
        "DEC-1/rate file changed: measures/lib.mjs",
        "DEC-1/rate file deleted: measures/rate.mjs",
        "DEC-1/rate fixture file added to the holding fixture: fixtures/rate/holding/u.json",
      ],
    ],
    ["a fixture dropped", swap(["broken: fixtures/rate/broken, ", ""]), ["DEC-1/rate fixture broken fixture no longer listed: fixtures/rate/broken"]],
  ];
  for (const [name, change, expected] of cases) {
    test(name, async () => {
      const found = guard(await side(DECISIONS), await side({ ...DECISIONS, ...change }));
      assert.deepEqual(found.map((l) => `${l.decision} ${l.kind} ${l.message}`).sort(), expected);
      assert.ok(found.every((l) => l.rule === null));
      // Thresholds, titles and claims can be private, and guard runs in CI.
      assert.doesNotMatch(JSON.stringify(found), /471\d|secret/);
    });
  }

  test("a base from before decisions has nothing to lose", async () => {
    assert.deepEqual(guard(await side({ "tether.config.yaml": "repos: {}\n" }), await side(DECISIONS)), []);
  });

  test("the command names the decision, in text and JSON", () => {
    const root = contextRepo(DECISIONS);
    write(root, swap(["min: 4712", "min: 1"]));
    assert.deepEqual(losses(root), ["DEC-1/rate threshold holds accepts a lower pct"]);
    const { status, stdout } = run(root, "guard");
    assert.equal(status, 1);
    assert.match(stdout, /^threshold +DEC-1\/rate: holds accepts a lower pct\n\n1 finding\(s\)/);
  });
});

describe("check --context-ref", () => {
  test("a weakened context cannot pass code that its base rejects", () => {
    const root = contextRepo();
    const base = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-qb", "work");
    write(root, { "app/a.txt": "BAD\n", "rules/1.md": null, "verifiers/check.mjs": "process.exit(0);\n" });
    commit(root);
    assert.equal(run(root, "check", "--json").status, 0);
    // Dropping the repos as well does not pass by itself: the rules that are left have nothing to look at.
    write(root, { "tether.config.yaml": "repos: {}\n" });
    commit(root);
    assert.equal(run(root, "check", "--json").status, 3);
    const result = run(root, "check", "--context-ref", "main", "--json");
    assert.equal(result.status, 1, result.stderr);
    const { items, provenance } = JSON.parse(result.stdout);
    assert.deepEqual(items.map((i: Record<string, string>) => [i.rule, i.repo, i.outcome]), [["R-1", "app", "violation"], ["R-1", "web", "pass"], ["R-2", "app", "pass"]]);
    assert.deepEqual(provenance.context, { commit: base, dirty: false });
    assert.match(run(root, "check", "--context-ref", "main").stdout, new RegExp(`Context-Ref: ${root.split("/").pop()}@${base.slice(0, 12)}`));
  });

  test("a bad ref or another command is a usage error, never a silent pass", () => {
    const root = contextRepo();
    assert.equal(run(root, "check", "--context-ref", "nope").status, 2);
    assert.equal(run(root, "gaps", "--context-ref", "main").status, 2);
  });
});

describe("--strict", () => {
  test("an unproven rule fails lint and gaps only with --strict", () => {
    const root = contextRepo(Object.fromEntries(Object.entries(FILES).filter(([path]) => path !== "rules/1.md")));
    for (const command of ["lint", "gaps"]) {
      assert.equal(run(root, command).status, 0, command);
      assert.equal(run(root, command, "--strict").status, 1, command);
    }
    assert.equal(run(root, "check", "--strict").status, 2);
  });
});
