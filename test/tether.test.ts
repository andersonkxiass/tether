import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildAgentIndex } from "../src/agent-index.ts";
import { check } from "../src/check.ts";
import { loadConfig } from "../src/config.ts";
import { coverage } from "../src/coverage.ts";
import { gaps, type Verdict } from "../src/gaps.ts";
import { lint } from "../src/lint.ts";
import { loadRegistry, parseFrontmatter } from "../src/registry.ts";
import type { Verifier } from "../src/schema.ts";
import { renderReport, report } from "../src/report.ts";
import { loadTeam, resolveOwner } from "../src/team.ts";
import { exec, runVerifier } from "../src/verifiers.ts";

const here = dirname(fileURLToPath(import.meta.url));
const example = resolve(here, "../examples/context-payments");
const cli = resolve(here, "../src/cli.ts");
const semgrepInstalled = spawnSync("semgrep", ["--version"]).status === 0;

const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** Writes a throwaway context repo: files maps relative paths to contents. */
function contextRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tether-"));
  temps.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function rule(fields: string): string {
  return `---\n${fields.trim()}\n---\nWhy this rule exists.\n`;
}

describe("frontmatter", () => {
  test("splits YAML from the body", () => {
    const parsed = parseFrontmatter("---\nid: A-1\n---\nbody\n");
    assert.deepEqual(parsed, { data: { id: "A-1" }, body: "body\n" });
  });
  test("returns undefined for prose without frontmatter", () => {
    assert.equal(parseFrontmatter("# Just a doc\n"), undefined);
  });
});

describe("team", () => {
  const team = "---\npeople:\n  - handle: ana\n    roles: [backend, lead]\n    accounts: { github: ana-gh, jira: acc-1 }\n  - handle: bo\n    roles: [mobile]\n---\nWho is who.\n";
  const owned = (id: string, owner: string) =>
    rule(`id: ${id}\ntitle: ${id}\nowner: ${owner}\nstatus: active\nscope: [api]\nverifier: { kind: manual }`);

  test("lint: an owner is a handle or role:<role> from the team file", async () => {
    const root = contextRepo({
      "tether.config.yaml": "team: TEAM.md\nrepos:\n  api: ./api\n",
      "TEAM.md": team,
      "rules/a.md": owned("T-1", "ana"),
      "rules/b.md": owned("T-2", "role:mobile"),
      "rules/c.md": owned("T-3", "carla"),
      "rules/d.md": owned("T-4", "role:design"),
    });
    const config = loadConfig({ cwd: root });
    const errors = lint(config, await loadRegistry(config)).filter((i) => i.severity === "error").map((i) => i.message);
    assert.deepEqual(errors.sort(), ["T-3: owner is not in the team file: carla", "T-4: nobody in the team file has role design"]);
  });

  test("lint: a broken team file is one error, not one per rule", async () => {
    const root = contextRepo({
      "tether.config.yaml": "team: TEAM.md\nrepos:\n  api: ./api\n",
      "TEAM.md": "---\npeople:\n  - handle: ana\n    roles: [x]\n  - handle: ana\n    roles: [y]\n---\n",
      "rules/a.md": owned("T-1", "nobody"),
    });
    const config = loadConfig({ cwd: root });
    const errors = lint(config, await loadRegistry(config)).filter((i) => i.severity === "error");
    assert.deepEqual(errors.map((i) => [i.file, i.message]), [["TEAM.md", "TEAM.md: duplicate handle ana"]]);
  });

  test("no team in the config: owner stays free text", async () => {
    const root = contextRepo({ "tether.config.yaml": "repos:\n  api: ./api\n", "rules/a.md": owned("T-1", "anyone") });
    const config = loadConfig({ cwd: root });
    assert.deepEqual(lint(config, await loadRegistry(config)).filter((i) => i.severity === "error"), []);
  });

  test("rules --json resolves owners to people", () => {
    const root = contextRepo({ "tether.config.yaml": "team: TEAM.md\nrepos:\n  api: ./api\n", "TEAM.md": team, "rules/a.md": owned("T-1", "role:lead") });
    const result = spawnSync(process.execPath, [cli, "rules", "--json"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const [only] = JSON.parse(result.stdout).rules;
    assert.deepEqual(only.owners, [{ handle: "ana", roles: ["backend", "lead"], accounts: { github: "ana-gh", jira: "acc-1" } }]);
  });
});

describe("owners in the output", () => {
  const files = (team: string) => ({
    "tether.config.yaml": `${team}repos:\n  api: ./api\n`,
    "api/a.txt": "x",
    "TEAM.md": "---\npeople:\n  - { handle: ana, roles: [backend] }\n  - { handle: bo, roles: [backend] }\n---\n",
    "rules/a.md": rule("id: T-1\ntitle: bad\nowner: role:backend\nstatus: active\nscope: [api]\nverifier: { kind: command, run: 'echo broken; false {target}' }"),
    "rules/b.md": rule("id: T-2\ntitle: good\nowner: ana\nstatus: active\nscope: [api]\nverifier: { kind: command, run: 'true {target}' }"),
  });
  const run = (root: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" }).stdout;

  test("check names the owner of a violation only, and --json of every item", () => {
    const root = contextRepo(files("team: TEAM.md\n"));
    const text = run(root, "check");
    assert.match(text, /FAIL T-1 \[api\] bad\n {7}owner: role:backend \(ana, bo\)\n {7}broken/);
    assert.equal(text.match(/owner:/g)!.length, 1);
    assert.deepEqual(JSON.parse(run(root, "check", "--json")).items.map((i: { owner: string }) => i.owner), ["role:backend", "ana"]);
  });

  test("rules shows owners; without a team file they are the text as written", () => {
    assert.match(run(contextRepo(files("team: TEAM.md\n")), "rules"), /T-1 .* role:backend \(ana, bo\)  bad\nT-2 .* ana {21}good/);
    assert.match(run(contextRepo(files("")), "rules"), /T-1 .* role:backend  bad/);
  });
});

describe("lint", () => {
  test("reports schema errors, duplicates, unknown scopes, missing refs and overdue reviews", async () => {
    const base = "owner: t\nstatus: active\nscope: [api]";
    const root = contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n",
      "rules/a.md": rule(`id: A-1\ntitle: a\n${base}\nreview_by: 2026-01-01\nverifier: { kind: manual }`),
      "rules/b.md": rule(`id: A-1\ntitle: dup\n${base}\nverifier: { kind: manual }`),
      "rules/c.md": rule(`id: A-2\ntitle: c\nowner: t\nstatus: active\nscope: [nowhere]\nverifier: { kind: manual }`),
      "rules/d.md": rule(`id: A-3\ntitle: d\n${base}\nverifier: { kind: command, run: "true" }\nfixtures: { violating: missing/dir }`),
      "rules/e.md": rule(`id: bad\ntitle: e\n${base}\nverifier: { kind: manual }`),
    });
    const config = loadConfig({ cwd: root });
    const issues = lint(config, await loadRegistry(config), new Date("2026-12-22T12:00:00Z"));
    const errors = issues.filter((i) => i.severity === "error").map((i) => `${i.file} ${i.message}`);

    const expectError = (pattern: RegExp) => assert.ok(errors.some((e) => pattern.test(e)), `no error matching ${pattern} in:\n${errors.join("\n")}`);
    expectError(/a\.md A-1: review overdue since 2026-01-01/);
    expectError(/b\.md A-1: duplicate id/);
    expectError(/c\.md A-2: scope names repo "nowhere"/);
    expectError(/d\.md A-3: command verifier must use \{target\}/);
    expectError(/d\.md A-3: fixture not found: missing\/dir/);
    expectError(/e\.md id: must look like ABC-123/);
  });

  test("the example registry has no errors", async () => {
    const config = loadConfig({ cwd: example });
    const issues = lint(config, await loadRegistry(config), new Date("2026-12-22T12:00:00Z"));
    assert.deepEqual(issues.filter((i) => i.severity === "error"), []);
  });
});

describe("example: context-payments", async () => {
  const config = loadConfig({ cwd: example });
  const { rules } = await loadRegistry(config);

  test("ignores prose without frontmatter", () => {
    assert.deepEqual(
      rules.map((r) => r.id),
      ["PAY-001", "PAY-002", "PAY-003", "PAY-004", "PAY-005"],
    );
  });

  test("check finds the handler without audit and passes the fee oracle", async () => {
    const outcomes = Object.fromEntries((await check(config, rules)).map((i) => [i.rule, i.outcome]));
    assert.equal(outcomes["PAY-001"], "violation");
    assert.equal(outcomes["PAY-002"], semgrepInstalled ? "pass" : "unavailable");
    assert.equal(outcomes["PAY-003"], "pass");
    assert.equal(outcomes["PAY-004"], "manual");
    assert.equal(outcomes["PAY-005"], "pass");
  });

  test("gaps proves the verifiers against their fixtures", async () => {
    const verdicts = Object.fromEntries((await gaps(config, rules)).map((i) => [i.rule, i.verdict]));
    assert.deepEqual(verdicts, {
      "PAY-001": "caught",
      "PAY-002": semgrepInstalled ? "caught" : "unavailable",
      "PAY-003": "caught",
      "PAY-004": "manual",
      "PAY-005": "untested",
    });
  });

  test("coverage counts executable and proven rules", () => {
    const judged = (verdicts: Record<string, Verdict>) => Object.entries(verdicts).map(([rule, verdict]) => ({ rule, title: rule, verdict, cases: [] }));
    const all = judged({ "PAY-001": "caught", "PAY-002": "caught", "PAY-003": "caught", "PAY-004": "manual", "PAY-005": "untested" });
    assert.deepEqual(coverage(rules, all).total, { scope: "all", active: 5, executable: 4, proven: 3, unjudged: 0, manual: 1 });
    // Having fixtures is not proof: only a verifier that caught them counts.
    const worse = judged({ "PAY-001": "gap", "PAY-002": "unavailable", "PAY-003": "false-positive", "PAY-004": "manual", "PAY-005": "error" });
    assert.deepEqual(coverage(rules, worse).total, { scope: "all", active: 5, executable: 4, proven: 0, unjudged: 2, manual: 1 });
  });

  test("the agent index has one line per rule and stays within budget", () => {
    const index = buildAgentIndex(config, rules);
    assert.equal(index.text.split("\n").filter((l) => l.startsWith("- PAY-")).length, 5);
    assert.ok(index.estimatedTokens <= index.budgetTokens);
  });

  test("--repo-path points a repo at another checkout", () => {
    const other = loadConfig({ cwd: example, repoPaths: ["backend-payments=/tmp/elsewhere"] });
    assert.equal(other.repos.get("backend-payments"), "/tmp/elsewhere");
  });
});

describe("gap and false-positive detection", () => {
  const files = (run: string) => ({
    "tether.config.yaml": "repos:\n  api: ./api\n",
    "api/.keep": "",
    "fixtures/bad/.keep": "",
    "fixtures/good/.keep": "",
    "rules/r.md": rule(
      `id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [api]\nverifier: { kind: command, run: '${run}' }\nfixtures: { violating: fixtures/bad, conforming: fixtures/good }`,
    ),
  });

  test("a verifier that never fails leaves a gap", async () => {
    const config = loadConfig({ cwd: contextRepo(files("node -e 0 {target}")) });
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "gap");
  });

  test("a verifier that always fails is a false positive", async () => {
    const config = loadConfig({ cwd: contextRepo(files('node -e "process.exit(1)" {target}')) });
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "false-positive");
  });

  test("a crashing verifier is an error, not a violation", async () => {
    const config = loadConfig({ cwd: contextRepo(files('node -e "process.exit(2)" {target}')) });
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "error");
  });
});

describe("cli", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: example, encoding: "utf8" });

  test("check exits 1 on a violation and prints JSON with --json", () => {
    const result = run("check", "--json");
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout);
    assert.ok(report.items.some((i: { outcome: string }) => i.outcome === "violation"));
    assert.match(report.provenance.context.commit, /^[0-9a-f]{40}$/);
  });

  test("unknown repo is a usage error", () => {
    assert.equal(run("check", "--repo", "nope").status, 2);
  });

  test("coverage exits 0 on the example", () => {
    // Not lint: lint depends on today's date versus review_by, and the example's dates will pass.
    assert.equal(run("coverage").status, 0);
  });
});

describe("long output", () => {
  const prints = (script: string) => exec(`${process.execPath} -e ${JSON.stringify(script)}`, null, here, 20_000);

  test("a violation keeps the first and the last lines of a long output", async () => {
    const root = contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n",
      "api/noisy.mjs": "console.log('FIRST'); for (let i = 0; i < 5000; i++) console.log('line ' + i); console.log('LAST'); process.exitCode = 1;",
      "rules/a.md": rule("id: L-1\ntitle: noisy\nowner: x\nstatus: active\nscope: [api]\nverifier: { kind: command, cwd: target, run: node noisy.mjs }"),
    });
    const config = loadConfig({ cwd: root });
    const verifier = { kind: "command", cwd: "target", run: "node noisy.mjs" } as Verifier;
    const result = await runVerifier(verifier, [join(root, "api")], config, join(root, "api"));
    assert.equal(result.outcome, "violation");
    assert.match(result.detail, /^FIRST\n/);
    assert.match(result.detail, /\nLAST$/);
    assert.equal(result.detail.split("…(truncated)…").length, 2);
    assert.ok(result.detail.length < 2100);
  });

  test("output that fits is not cut or marked", async () => {
    const result = await prints("console.log('x'.repeat(12000))");
    assert.equal(result.output, `${"x".repeat(12000)}\n`);
  });
});

describe("preconditions, cwd and placeholders", () => {
  const repoWith = (verifier: string) =>
    contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n  other: ./other\n",
      "api/marker.txt": "here\n",
      "other/.keep": "",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [api]\nverifier: ${verifier}`),
    });
  const outcomeOf = async (verifier: string) => {
    const config = loadConfig({ cwd: repoWith(verifier) });
    const [item] = await check(config, (await loadRegistry(config)).rules);
    return item!;
  };

  test("cwd: target runs the command in the repo root, without {target}", async () => {
    const item = await outcomeOf("{ kind: command, cwd: target, run: 'test -f marker.txt' }");
    assert.equal(item.outcome, "pass");
  });

  test("a missing required executable is unavailable, not a violation", async () => {
    const item = await outcomeOf("{ kind: command, run: 'node -e 0 {target}', requires: [no-such-tool-xyz] }");
    assert.equal(item.outcome, "unavailable");
    assert.match(item.detail, /no-such-tool-xyz is not installed/);
  });

  test("a failed available_if is unavailable, and the command does not run", async () => {
    const item = await outcomeOf("{ kind: command, run: 'exit 1 {target}', available_if: 'exit 3' }");
    assert.equal(item.outcome, "unavailable");
  });

  test("env values expand {repo:<name>}", async () => {
    const item = await outcomeOf(`{ kind: command, cwd: target, run: 'test -f "$OTHER/.keep"', env: { OTHER: '{repo:other}' } }`);
    assert.equal(item.outcome, "pass");
  });

  test("lint flags an unknown {repo:<name>}", async () => {
    const root = repoWith("{ kind: command, cwd: target, run: 'ls {repo:ghost}' }");
    const config = loadConfig({ cwd: root });
    const issues = lint(config, await loadRegistry(config));
    assert.ok(issues.some((i) => i.severity === "error" && /\{repo:ghost\}/.test(i.message)));
  });
});

describe("mutants on scratch clones", () => {
  /** A git repo with one committed file, and a patch that writes BAD into it. */
  function gitRepoWithPatch(): { repo: string; patch: string; harmless: string } {
    const repo = mkdtempSync(join(tmpdir(), "tether-repo-"));
    temps.push(repo);
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    writeFileSync(join(repo, "a.txt"), "ok\n");
    git("init", "-q");
    git("add", "a.txt");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    writeFileSync(join(repo, "a.txt"), "BAD\n");
    const patch = git("diff");
    git("checkout", "-q", "--", "a.txt");
    writeFileSync(join(repo, "b.txt"), "unrelated\n");
    git("add", "-N", "b.txt");
    const harmless = git("diff");
    git("reset", "-q");
    rmSync(join(repo, "b.txt"));
    return { repo, patch, harmless };
  }

  const setup = (verifier: string, mutants: string, cloneSetup = "") => {
    const { repo, patch, harmless } = gitRepoWithPatch();
    const repoEntry = cloneSetup ? `{ path: '${repo}', clone_setup: '${cloneSetup}' }` : `'${repo}'`;
    const root = contextRepo({
      "tether.config.yaml": `repos:\n  app: ${repoEntry}\n`,
      "mutants/bad.patch": patch,
      "mutants/harmless.patch": harmless,
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [app]\nverifier: ${verifier}\nmutants: ${mutants}`),
    });
    return { config: loadConfig({ cwd: root }), repo };
  };
  const noBad = "{ kind: command, cwd: target, run: 'if grep -q BAD a.txt; then exit 1; fi' }";

  test("a mutant the verifier flags is caught, after a passing clean clone", async () => {
    const { config, repo } = setup(noBad, "[mutants/bad.patch]");
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "caught");
    assert.deepEqual(
      item!.cases.map((c) => [c.kind, c.outcome]),
      [
        ["baseline", "pass"],
        ["mutant", "violation"],
      ],
    );
    assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).stdout, "", "the original repo is untouched");
  });

  test("a mutant the verifier misses is a gap", async () => {
    const { config } = setup(noBad, "[mutants/harmless.patch]");
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "gap");
  });

  test("clone_setup runs once in the clone and survives the reset between mutants", async () => {
    const verifier = "{ kind: command, cwd: target, run: 'test -f node_modules/marker || exit 2; if grep -q BAD a.txt; then exit 1; fi' }";
    const { config } = setup(verifier, "[mutants/bad.patch, mutants/bad.patch]", "mkdir node_modules && touch node_modules/marker");
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "caught", JSON.stringify(item!.cases, null, 2));
    assert.equal(item!.cases.length, 3);
  });

  test("gaps --mutant judges only the given patch, leaving the rule as it is", () => {
    const { config } = setup(noBad, "[mutants/harmless.patch]");
    const run = (patch: string) =>
      spawnSync(process.execPath, [cli, "gaps", "--rule", "R-1", "--mutant", join(config.root, patch), "--json"], { cwd: config.root, encoding: "utf8" });
    const caught = JSON.parse(run("mutants/bad.patch").stdout).items[0];
    assert.equal(caught.verdict, "caught");
    assert.deepEqual(caught.cases.map((c: { kind: string }) => c.kind), ["baseline", "mutant"]);
    assert.equal(JSON.parse(run("mutants/harmless.patch").stdout).items[0].verdict, "gap");
    assert.equal(spawnSync(process.execPath, [cli, "gaps", "--mutant", "x.patch"], { cwd: config.root }).status, 2, "needs one --rule");
  });

  test("a clean clone that fails stops its mutants from being judged", async () => {
    const { config } = setup("{ kind: command, cwd: target, run: 'exit 1' }", "[mutants/bad.patch]");
    const [item] = await gaps(config, (await loadRegistry(config)).rules);
    assert.equal(item!.verdict, "error");
    assert.deepEqual(item!.cases.map((c) => c.kind), ["baseline"]);
  });
});

describe("vacuous passes", () => {
  test("vacuous_if turns a pass that checked nothing into vacuous", async () => {
    const root = contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n",
      "api/.keep": "",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [api]\nverifier: { kind: command, cwd: target, run: 'echo nothing to check', vacuous_if: 'nothing to check' }`),
    });
    const config = loadConfig({ cwd: root });
    const [item] = await check(config, (await loadRegistry(config)).rules);
    assert.equal(item!.outcome, "vacuous");
  });
});

describe("check on a ratchet below its baseline", () => {
  const files = (counts: string) => ({
    "tether.config.yaml": "repos: { app: ./app }\n",
    "app/.keep": "",
    "base.json": '{"a":2,"b":1,"c":1,"d":1,"e":1}',
    "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [app]\nverifier: { kind: ratchet, measure: "echo '${counts}'", baseline: base.json }`),
  });
  const run = (root: string, ...args: string[]) => spawnSync(process.execPath, [cli, "check", ...args], { cwd: root, encoding: "utf8" });

  test("a pass says which numbers dropped, and where to look", () => {
    const root = contextRepo(files('{\\"a\\":1}'));
    const text = run(root);
    assert.equal(text.status, 0);
    assert.match(text.stdout, /ok {3}R-1 .*\n +below the baseline: a 2 -> 1, b 1 -> 0, c 1 -> 0 and 2 more\. `tether ratchet` shows whether it can go down/);
    assert.match(JSON.parse(run(root, "--json").stdout).items[0].hint, /^below the baseline: a 2 -> 1/);
  });

  test("a pass at the baseline has no hint", () => {
    const root = contextRepo(files('{\\"a\\":2,\\"b\\":1,\\"c\\":1,\\"d\\":1,\\"e\\":1}'));
    assert.doesNotMatch(run(root).stdout, /baseline/);
    assert.ok(!("hint" in JSON.parse(run(root, "--json").stdout).items[0]));
  });
});

describe("check on a repo that is not there", () => {
  const verifier = "{ kind: command, run: 'true' }";
  const run = (root: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, "check", "--json", ...args], { cwd: root, encoding: "utf8" });
    return { status: result.status, items: JSON.parse(result.stdout).items as Array<{ rule: string; outcome: string; detail: string }> };
  };

  test("a missing checkout is unavailable and exits 3, with and without --changed", () => {
    const root = contextRepo({
      "tether.config.yaml": "repos: { app: ./app, gone: ./gone }\n",
      "app/.keep": "",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [app, gone]\nverifier: ${verifier}`),
    });
    for (const args of [[], ["--changed"]]) {
      const { status, items } = run(root, ...args);
      assert.deepEqual(items.map((i) => i.outcome), ["pass", "unavailable"]);
      assert.match(items[1]!.detail, /repo path not found: .*gone \(use --repo-path gone=<dir>/);
      assert.equal(status, 3);
    }
    assert.equal(run(root, "--repo", "app").status, 0);
    assert.equal(run(root, "--repo-path", "gone=app").status, 0);
  });

  test("a repo the config does not name exits 3", () => {
    const root = contextRepo({
      "tether.config.yaml": "repos: { app: ./app }\n",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [typo]\nverifier: ${verifier}`),
    });
    const { status, items } = run(root);
    assert.equal(items[0]!.outcome, "unavailable");
    assert.equal(status, 3);
  });

  test("a violation elsewhere still exits 1", () => {
    const root = contextRepo({
      "tether.config.yaml": "repos: { app: ./app, gone: ./gone }\n",
      "app/.keep": "",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [app, gone]\nverifier: { kind: command, run: 'exit 1' }`),
    });
    assert.equal(run(root).status, 1);
  });

  test("a rule that people check needs no checkout", () => {
    const root = contextRepo({
      "tether.config.yaml": "repos: { gone: ./gone }\n",
      "rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [gone]\nverifier: { kind: manual, how: ask }`),
    });
    const { status, items } = run(root);
    assert.equal(items[0]!.outcome, "manual");
    assert.equal(status, 0);
  });
});

describe("check --changed", () => {
  test("a repo that is a folder of a larger git repo: its changes are seen", () => {
    const root = contextRepo({
      "ctx/tether.config.yaml": "repos: { app: ../app }\n",
      "ctx/rules/r.md": rule(`id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [app]\nverifier: { kind: command, run: "! grep -rq BAD {target}", paths: src }`),
      "app/src/ação.txt": "ok\n",
      "app/other.txt": "ok\n",
    });
    const git = (...args: string[]) => assert.equal(spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root }).status, 0);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "i");
    const status = () => spawnSync(process.execPath, [cli, "check", "--changed", "--json"], { cwd: join(root, "ctx"), encoding: "utf8" });
    writeFileSync(join(root, "app/other.txt"), "x\n");
    assert.equal(JSON.parse(status().stdout).items[0].outcome, "skipped");
    writeFileSync(join(root, "app/src/ação.txt"), "BAD\n");
    assert.equal(JSON.parse(status().stdout).items[0].outcome, "violation");
  });

  test("globs: ** crosses folders, * does not", async () => {
    const { globToRegExp } = await import("../src/changed.ts");
    assert.ok(globToRegExp("docs/**").test("docs/plans/a.md"));
    assert.ok(globToRegExp("**/package.json").test("package.json"));
    assert.ok(globToRegExp("**/package.json").test("apps/web/package.json"));
    assert.ok(globToRegExp("apps/*/src/**").test("apps/web/src/x/y.ts"));
    assert.ok(!globToRegExp("apps/*/src/**").test("apps/web/lib/y.ts"));
    assert.ok(!globToRegExp("docs/*.md").test("docs/plans/a.md"));
  });

  test("runs only the rules whose watched files changed, untracked files included", async () => {
    const repo = mkdtempSync(join(tmpdir(), "tether-changed-"));
    temps.push(repo);
    const git = (...args: string[]) => assert.equal(spawnSync("git", args, { cwd: repo }).status, 0);
    mkdirSync(join(repo, "docs"));
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "docs/a.md"), "a\n");
    writeFileSync(join(repo, "src/x.ts"), "x\n");
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    writeFileSync(join(repo, "docs/new.md"), "untracked\n");

    const verifier = "{ kind: command, cwd: target, run: 'true' }";
    const root = contextRepo({
      "tether.config.yaml": `repos:\n  app: '${repo}'\n`,
      "rules/docs.md": rule(`id: R-1\ntitle: docs\nowner: t\nstatus: active\nscope: [app]\nverifier: ${verifier}\nwatch: docs/**`),
      "rules/src.md": rule(`id: R-2\ntitle: src\nowner: t\nstatus: active\nscope: [app]\nverifier: ${verifier}\nwatch: src/**`),
      "rules/paths.md": rule(`id: R-3\ntitle: paths\nowner: t\nstatus: active\nscope: [app]\nverifier: { kind: command, run: 'true {target}', paths: src }`),
      "rules/all.md": rule(`id: R-4\ntitle: all\nowner: t\nstatus: active\nscope: [app]\nverifier: ${verifier}`),
    });
    const config = loadConfig({ cwd: root });
    const outcomes = Object.fromEntries((await check(config, (await loadRegistry(config)).rules, { changedSince: "HEAD" })).map((i) => [i.rule, i.outcome]));
    assert.deepEqual(outcomes, { "R-1": "pass", "R-2": "skipped", "R-3": "skipped", "R-4": "pass" });
  });

  test("a repo that is a plain folder, not a git work tree, runs every rule", async () => {
    const folder = mkdtempSync(join(tmpdir(), "tether-plain-"));
    temps.push(folder);
    writeFileSync(join(folder, "a.md"), "a\n");
    const root = contextRepo({
      "tether.config.yaml": `repos:\n  notes: '${folder}'\n`,
      "rules/notes.md": rule("id: R-1\ntitle: notes\nowner: t\nstatus: active\nscope: [notes]\nverifier: { kind: command, cwd: target, run: 'true' }\nwatch: '*.md'"),
    });
    const config = loadConfig({ cwd: root });
    const [item] = await check(config, (await loadRegistry(config)).rules, { changedSince: "HEAD" });
    assert.equal(item!.outcome, "pass");
  });
});

describe("init", () => {
  test("creates a context repo whose example rule lints clean and is caught by its fixtures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tether-init-"));
    temps.push(dir);
    const result = spawnSync(process.execPath, [cli, "init", dir], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const config = loadConfig({ cwd: dir });
    const registry = await loadRegistry(config);
    assert.deepEqual(lint(config, registry).filter((i) => i.severity === "error"), []);
    assert.deepEqual(resolveOwner(registry.rules[0]!.owner, loadTeam(config)!).map((p) => p.handle), ["your-name"]);
    const [item] = await gaps(config, registry.rules);
    assert.equal(item!.verdict, "caught");
  });

  test("refuses a folder that already has a config", () => {
    const dir = contextRepo({ "tether.config.yaml": "repos: {}\n" });
    assert.equal(spawnSync(process.execPath, [cli, "init", dir]).status, 2);
  });
});

describe("ratchet verifiers", () => {
  /** A context whose measure prints the JSON stored in the repo's counts.json. */
  const ratchetRepo = (counts: object, baseline: object) =>
    contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n",
      "api/counts.json": JSON.stringify(counts),
      "baseline.json": JSON.stringify(baseline),
      "rules/r.md": rule(
        "id: R-1\ntitle: r\nowner: t\nstatus: active\nscope: [api]\nverifier: { kind: ratchet, cwd: target, measure: 'cat counts.json', baseline: baseline.json }",
      ),
    });
  const load = async (root: string) => {
    const config = loadConfig({ cwd: root });
    return { config, rules: (await loadRegistry(config)).rules };
  };

  test("check passes at or under the baseline and fails above it", async () => {
    const under = await load(ratchetRepo({ "a.ts": 1 }, { "a.ts": 2 }));
    assert.equal((await check(under.config, under.rules))[0]!.outcome, "pass");
    const over = await load(ratchetRepo({ "a.ts": 3, "new.ts": 1 }, { "a.ts": 2 }));
    const [item] = await check(over.config, over.rules);
    assert.equal(item!.outcome, "violation");
    assert.match(item!.detail, /a\.ts: 3 \(baseline 2\)/);
    assert.match(item!.detail, /new\.ts: 1 \(baseline 0\)/);
  });

  test("a measure that does not print a JSON object of numbers is an error", async () => {
    const bad = await load(ratchetRepo({ "a.ts": -1 }, {}));
    assert.equal((await check(bad.config, bad.rules))[0]!.outcome, "error");
  });

  test("ratchet lowers the baseline only with --write, and drops keys that reach 0", async () => {
    const { ratchet } = await import("../src/ratchet.ts");
    const root = ratchetRepo({ "a.ts": 1 }, { "a.ts": 3, "gone.ts": 2 });
    const { config, rules } = await load(root);
    const [dry] = await ratchet(config, rules, { write: false });
    assert.equal(dry!.status, "tightenable");
    assert.deepEqual(dry!.changes, [
      { key: "a.ts", from: 3, to: 1 },
      { key: "gone.ts", from: 2, to: 0 },
    ]);
    assert.deepEqual(JSON.parse(readFileSync(join(root, "baseline.json"), "utf8")), { "a.ts": 3, "gone.ts": 2 });
    const [written] = await ratchet(config, rules, { write: true });
    assert.equal(written!.status, "tightened");
    assert.deepEqual(JSON.parse(readFileSync(join(root, "baseline.json"), "utf8")), { "a.ts": 1 });
  });

  test("ratchet never lowers anything while a key is above its baseline", async () => {
    const { ratchet } = await import("../src/ratchet.ts");
    const root = ratchetRepo({ "a.ts": 5, "b.ts": 0 }, { "a.ts": 3, "b.ts": 2 });
    const { config, rules } = await load(root);
    const [item] = await ratchet(config, rules, { write: true });
    assert.equal(item!.status, "blocked");
    assert.deepEqual(JSON.parse(readFileSync(join(root, "baseline.json"), "utf8")), { "a.ts": 3, "b.ts": 2 });
  });

  test("ratchet skips a rule when a repo in scope is missing", async () => {
    const { ratchet } = await import("../src/ratchet.ts");
    const root = ratchetRepo({ "a.ts": 0 }, { "a.ts": 3 });
    const config = loadConfig({ cwd: root, repoPaths: ["api=/nonexistent/tether"] });
    const [item] = await ratchet(config, (await loadRegistry(config)).rules, { write: true });
    assert.equal(item!.status, "skipped");
  });
});

test("--version matches package.json", () => {
  const { version } = JSON.parse(readFileSync(resolve(here, "../package.json"), "utf8"));
  assert.equal(spawnSync(process.execPath, [cli, "--version"], { encoding: "utf8" }).stdout.trim(), version);
});

describe("--rule and schemaVersion", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: example, encoding: "utf8" });

  test("--rule runs only the named rules", () => {
    const report = JSON.parse(run("check", "--rule", "PAY-003", "--json").stdout);
    assert.deepEqual(
      report.items.map((i: { rule: string }) => i.rule),
      ["PAY-003"],
    );
  });

  test("rules --json lists rules, with repo paths resolved", () => {
    const report = JSON.parse(run("rules", "--rule", "PAY-001", "--json").stdout);
    assert.equal(report.rules.length, 1);
    assert.equal(report.rules[0].id, "PAY-001");
    assert.match(report.rules[0].file, /^rules\//);
    assert.ok(Object.values(report.repos).every((p) => typeof p === "string" && p.startsWith("/")));
  });

  test("an unknown --rule is a usage error", () => {
    assert.equal(run("gaps", "--rule", "NOPE-1").status, 2);
  });

  test("every --json output carries schemaVersion 1", () => {
    for (const command of ["lint", "coverage", "check", "gaps", "ratchet", "report", "guard", "map", "budget", "index", "rules"]) {
      assert.equal(JSON.parse(run(command, "--json").stdout).schemaVersion, 1, command);
    }
  });
});

describe("report", () => {
  const command = (id: string, extra: string) => rule(`id: ${id}\ntitle: "${id} a|b"\nowner: ana\nstatus: active\nscope: [api]\n${extra}`);
  const root = () =>
    contextRepo({
      "tether.config.yaml": "repos:\n  api: ./api\n",
      "api/a.txt": "x\n",
      "bad/a.txt": "x\n",
      "base.json": '{ "a": 5 }',
      "rules/1.md": command("T-1", 'review_by: 2026-01-01\nverifier: { kind: command, run: "echo broken; false {target}" }\nfixtures: { violating: bad }'),
      "rules/2.md": command("T-2", 'verifier: { kind: command, run: "true {target}" }\nfixtures: { violating: bad }'),
      "rules/3.md": command("T-3", 'verifier: { kind: command, run: "true {target}", requires: [no-such-tool-xyz] }\nfixtures: { violating: bad }'),
      "rules/4.md": command("T-4", `verifier: { kind: ratchet, measure: "echo '{\\"a\\": 3}' # {target}", baseline: base.json }`),
    });
  const build = async (dir: string) => {
    const config = loadConfig({ cwd: dir });
    return report(config, await loadRegistry(config), new Date("2026-01-11T12:00:00Z"));
  };

  test("collects what the other commands find", async () => {
    const result = await build(root());
    assert.deepEqual(result.coverage.total, { scope: "all", active: 4, executable: 4, proven: 1, unjudged: 1, manual: 0 });
    assert.deepEqual(result.check.map((i) => i.outcome), ["violation", "pass", "unavailable", "pass"]);
    assert.deepEqual(result.gaps.map((i) => i.verdict), ["caught", "gap", "unavailable", "untested"]);
    assert.deepEqual(result.ratchets.map((i) => [i.status, i.measured, i.allowed]), [["tightenable", 3, 5]]);
    assert.deepEqual(result.reviews.map((i) => [i.rule, i.days]), [["T-1", -10]]);
  });

  test("Markdown is the same on every run, names what did not run and escapes titles", async () => {
    const dir = root();
    const text = renderReport(await build(dir));
    assert.equal(renderReport(await build(dir)), text);
    assert.match(text, /Rules with a proven verifier \| 1 of 4 \(25%\)/);
    assert.match(text, /\| T-1 \| api \| ana \| T-1 a\\\|b \|/);
    assert.match(text, /\| T-3 \| check in api \| unavailable \| no-such-tool-xyz is not installed \|/);
    assert.match(text, /\| T-4 \| tightenable \| 3 \| 5 \|/);
    assert.match(text, /10 day\(s\) overdue/);
  });

  test("cli: findings exit 0, --out writes the file, bad options and broken rules do not pass", () => {
    const dir = root();
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, "report", ...args], { cwd: dir, encoding: "utf8" });
    const written = run("--format", "json", "--out", "r.json");
    assert.equal(written.status, 0, written.stderr);
    assert.equal(written.stdout, "");
    assert.equal(JSON.parse(readFileSync(join(dir, "r.json"), "utf8")).schemaVersion, 1);
    for (const args of [["--format", "html"], ["--json", "--format", "md"], ["--rule", "T-1"], ["--repo", "api"]]) assert.equal(run(...args).status, 2, args.join(" "));
    writeFileSync(join(dir, "rules/broken.md"), rule("id: nope"));
    const broken = run();
    assert.equal(broken.status, 1);
    assert.match(broken.stdout, /error\(s\) in rule files/);
  });
});
