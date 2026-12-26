import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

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
  const found = JSON.parse(result.stdout).losses as Array<{ rule: string | null; kind: string; message: string }>;
  assert.equal(result.status, found.length > 0 ? 1 : 0);
  return found.map((l) => `${l.rule} ${l.kind} ${l.message}`).sort();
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

describe("check --context-ref", () => {
  test("a weakened context cannot pass code that its base rejects", () => {
    const root = contextRepo();
    const base = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-qb", "work");
    write(root, { "app/a.txt": "BAD\n", "rules/1.md": null, "verifiers/check.mjs": "process.exit(0);\n", "tether.config.yaml": "repos: {}\n" });
    commit(root);
    assert.equal(run(root, "check", "--json").status, 0);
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
