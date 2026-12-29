import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { assumptions } from "../src/assumptions.ts";
import { loadConfig } from "../src/config.ts";
import { lintDecisions, loadDecisions } from "../src/decisions.ts";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "../src/cli.ts");
const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const CONFIG = "decisions: decisions/*.md\nrepos: {}\n";
const TODAY = new Date("2027-05-10T12:00:00Z");

interface Setup {
  /** Extra or replaced lines of the assumption. */
  fields?: Record<string, string>;
  status?: string;
  /** What `measure`, a cat, finds; null leaves the file out. */
  data?: string | null;
  broken?: string;
  holding?: string;
  files?: Record<string, string>;
}

function context({ fields = {}, status = "accepted", data = '{"n":500,"pct":25}', broken = '{"n":500,"pct":19}', holding = '{"n":500,"pct":20}', files = {} }: Setup = {}): string {
  const all: Record<string, string> = {
    id: "rate",
    claim: "secret-claim",
    measure: "cat {target}",
    data: "data.json",
    needs: "{ n: { min: 200 } }",
    holds: "{ pct: { min: 20 } }",
    review_by: "2027-06-30",
    fixtures: "{ broken: broken.json, holding: holding.json }",
    ...fields,
  };
  const lines = Object.entries(all).filter(([, v]) => v !== "").map(([k, v], i) => `${i === 0 ? "  - " : "    "}${k}: ${v}`);
  return write({
    "tether.config.yaml": CONFIG,
    "decisions/d.md": `---\nid: DEC-1\ntitle: secret-title\nowner: ana\nstatus: ${status}\nassumptions:\n${lines.join("\n")}\n---\nWhy.\n`,
    ...(data === null ? {} : { "data.json": data }),
    "broken.json": broken,
    "holding.json": holding,
    ...files,
  });
}

function write(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tether-assume-"));
  temps.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

async function judge(setup: Setup = {}, today = TODAY, showValues = false) {
  const config = loadConfig({ cwd: context(setup) });
  const { decisions, issues } = await loadDecisions(config);
  assert.deepEqual(issues, []);
  const [item] = await assumptions(config, decisions, { today, showValues });
  return item!;
}

async function lintOf(root: string, strict = false) {
  const config = loadConfig({ cwd: root });
  return lintDecisions(config, await loadDecisions(config), strict).map((i) => `${i.severity} ${i.message}`);
}

/** For runs of the CLI, which use the real clock: not overdue for a long time. */
const live = (setup: Setup = {}) => context({ ...setup, fields: { review_by: "2099-01-01", ...setup.fields } });
const run = (root: string, ...args: string[]) => spawnSync("node", [cli, ...args], { cwd: root, encoding: "utf8" });

describe("assumptions: outcomes", { concurrency: true }, () => {
  test("holds at the threshold, broken under it", async () => {
    assert.equal((await judge({ data: '{"n":200,"pct":20}' })).outcome, "holds");
    const broken = await judge({ data: '{"n":200,"pct":19.99}' });
    assert.deepEqual([broken.outcome, broken.numbers, broken.proven], ["broken", ["pct"], true]);
  });

  test("max is a bound too", async () => {
    const setup = { fields: { holds: "{ pct: { min: 20, max: 30 } }" } };
    assert.equal((await judge({ ...setup, data: '{"n":200,"pct":30}' })).outcome, "holds");
    assert.equal((await judge({ ...setup, data: '{"n":200,"pct":31}' })).outcome, "broken");
  });

  test("too little data is neither holds nor broken", async () => {
    for (const pct of [5, 90]) assert.equal((await judge({ data: `{"n":199,"pct":${pct}}` })).outcome, "not-enough-data");
  });

  test("a number the measure does not print is an error, not 0", async () => {
    const setup = { fields: { holds: "{ pct: { max: 50 } }" }, broken: '{"n":500,"pct":51}' };
    const item = await judge({ ...setup, data: '{"n":500}' });
    assert.deepEqual([item.outcome, item.numbers], ["error", ["pct"]]);
    assert.equal((await judge({ data: '{"pct":50}' })).outcome, "error");
  });

  test("before judge_from nothing is measured, and missing data is fine", async () => {
    const fields = { judge_from: "2027-05-11" };
    assert.equal((await judge({ fields, data: null })).outcome, "early");
    assert.equal((await judge({ fields, data: null }, new Date("2027-05-11T00:00:00Z"))).outcome, "unavailable");
  });

  test("a measure that gets a fixture wrong gives no verdict on real data", async () => {
    const blind = await judge({ broken: '{"n":500,"pct":20}' });
    assert.deepEqual([blind.outcome, blind.proven], ["unproven", false]);
    assert.match(blind.detail, /broken\.json: expected broken, got holds/);
    assert.equal((await judge({ holding: '{"n":500,"pct":1}', data: '{"n":500,"pct":1}' })).outcome, "unproven");
    // Too little data in a broken fixture shows nothing about the threshold.
    assert.equal((await judge({ broken: '{"n":1,"pct":1}' })).outcome, "unproven");
    assert.equal((await judge({ broken: "not json" })).outcome, "unproven");
  });

  test("without a broken fixture it is judged, but not proven", async () => {
    const item = await judge({ fields: { fixtures: "{ holding: holding.json }" } });
    assert.deepEqual([item.outcome, item.proven], ["holds", false]);
  });

  test("overdue: from the day after review_by, unless it is broken", async () => {
    const late = new Date("2027-07-01T00:00:00Z");
    assert.equal((await judge({}, new Date("2027-06-30T23:59:00Z"))).outcome, "holds");
    assert.equal((await judge({}, late)).outcome, "overdue");
    assert.equal((await judge({ data: '{"n":500,"pct":1}' }, late)).outcome, "broken");
    for (const data of [null, '{"n":1,"pct":1}']) {
      const item = await judge({ data }, late);
      assert.equal(item.outcome, "overdue");
      assert.match(item.detail, data === null ? /unavailable/ : /not-enough-data/);
    }
  });

  test("manual until its review date, then overdue", async () => {
    const fields = { measure: "", data: "", needs: "", holds: "", fixtures: "", how: "ask support" };
    const item = await judge({ fields });
    assert.deepEqual([item.outcome, item.proven], ["manual", null]);
    assert.equal((await judge({ fields }, new Date("2027-07-01T00:00:00Z"))).outcome, "overdue");
  });

  test("available_if guards the real data only, requires both", async () => {
    const stale = await judge({ fields: { available_if: "echo secret-row; exit 1" } });
    assert.deepEqual([stale.outcome, stale.fixtures.every((f) => f.ok)], ["unavailable", true]);
    assert.ok(!JSON.stringify(stale).includes("secret-row"));
    assert.equal((await judge({ fields: { requires: "[no-such-tool-xyz]" } })).outcome, "unavailable");
  });

  test("only accepted decisions are judged", async () => {
    for (const status of ["draft", "superseded"]) assert.equal(await judge({ status }), undefined);
  });
});

describe("assumptions: private values", { concurrency: true }, () => {
  const leaks = /31337|secret|hunter2/;

  test("measured values, claims and titles are in neither text nor JSON unless asked for", () => {
    for (const data of ['{"n":31337,"pct":1}', '{"n":31337,"pct":90}', '{"n":0.31337,"pct":1}', '{"n":500,"secret-key":31337}']) {
      const root = live({ data });
      for (const args of [["assumptions"], ["assumptions", "--json"]]) {
        const { stdout, stderr } = run(root, ...args);
        assert.match(stdout, /DEC-1\/rate/);
        assert.doesNotMatch(stdout + stderr, leaks);
      }
      assert.match(run(root, "assumptions", "--show-values").stdout, /31337/);
    }
  });

  test("what a failing measure prints is withheld", () => {
    const failing = (body: string) => live({ fields: { measure: "sh m.sh {target}" }, files: { "m.sh": `case "$1" in *data.json) ${body};; *) cat "$1";; esac\n` } });
    for (const body of ["echo postgres://u:hunter2@db; exit 2", "echo '{\"hunter2\": -1}'", "echo hunter2"]) {
      const root = failing(body);
      for (const args of [["assumptions"], ["assumptions", "--json"]]) {
        const result = run(root, ...args);
        assert.equal(result.status, 3, result.stdout);
        assert.doesNotMatch(result.stdout + result.stderr, leaks);
      }
      assert.match(run(root, "assumptions", "--show-values").stdout, /hunter2/);
    }
  });
});

describe("assumptions: command", { concurrency: true }, () => {
  test("exit codes", () => {
    assert.equal(run(live(), "assumptions").status, 0);
    assert.equal(run(live({ data: '{"n":500,"pct":1}' }), "assumptions").status, 1);
    assert.equal(run(live({ data: '{"n":1,"pct":1}' }), "assumptions").status, 0);
    assert.equal(run(live({ data: null }), "assumptions").status, 3);
    assert.equal(run(write({ "tether.config.yaml": "repos: {}\n" }), "assumptions").status, 2);
    assert.equal(run(live(), "assumptions", "--rule", "X-1").status, 2);
    assert.equal(run(live(), "lint", "--show-values").status, 2);
  });

  test("a decision that cannot be read is a finding, not a pass", () => {
    const result = run(live({ fields: { review_by: "2027-02-30" } }), "assumptions");
    assert.equal(result.status, 1);
    assert.match(result.stdout, /review_by: must be a real date/);
  });

  test("a broken or overdue assumption changes neither check nor lint", () => {
    const root = live({ data: '{"n":500,"pct":1}', fields: { review_by: "2020-01-01" } });
    assert.equal(run(root, "assumptions").status, 1);
    assert.equal(run(root, "check").status, 0);
    assert.equal(run(root, "lint").status, 0);
  });

  test("lint counts decisions only when the config names them", () => {
    assert.equal(JSON.parse(run(live(), "lint", "--json").stdout).decisions, 1);
    const without = write({ "tether.config.yaml": "repos: {}\n", "decisions/adr.md": "---\nstatus: proposed\n---\nAn existing record.\n" });
    const result = JSON.parse(run(without, "lint", "--json").stdout);
    assert.deepEqual([Object.hasOwn(result, "decisions"), result.issues], [false, []]);
  });
});

describe("assumptions: lint", { concurrency: true }, () => {
  test("a good decision has no issues", async () => assert.deepEqual(await lintOf(context(), true), []));

  const bad: Array<[string, Record<string, string>, RegExp]> = [
    ["neither measure nor how", { measure: "" }, /either measure or/],
    ["both measure and how", { how: "ask" }, /either measure or/],
    ["how with a threshold", { measure: "", how: "ask" }, /holds: only works with measure/],
    ["no {target}", { measure: "cat data.json" }, /must use \{target\}/],
    ["no data", { data: "" }, /data: required/],
    ["no threshold", { holds: "" }, /holds: required/],
    ["empty threshold", { holds: "{ pct: {} }" }, /needs min, max or both/],
    ["min above max", { holds: "{ pct: { min: 5, max: 4 } }" }, /min is above max/],
    ["no review date", { review_by: "" }, /review_by/],
    ["judge_from after review_by", { judge_from: "2027-07-01" }, /is after review_by/],
    ["a field tether does not know", { hold: "{ pct: { min: 1 } }" }, /[Uu]nrecognized key/],
    ["unknown repo", { measure: "cat {target} {repo:nope}/x" }, /not in tether\.config\.yaml/],
    ["missing fixture", { fixtures: "{ broken: gone.json }" }, /fixture not found: gone\.json/],
  ];
  for (const [name, fields, message] of bad) {
    test(name, async () => assert.match((await lintOf(context({ fields }))).filter((m) => m.startsWith("error")).join("\n"), message));
  }

  test("no broken fixture: a warning, and an error with --strict", async () => {
    const root = context({ fields: { fixtures: "" } });
    assert.match((await lintOf(root))[0]!, /^warning .*no broken fixture/);
    assert.match((await lintOf(root, true))[0]!, /^error .*no broken fixture/);
  });

  test("duplicate ids, replaced_by and records without assumptions", async () => {
    const decision = (id: string, rest: string) => `---\nid: ${id}\ntitle: t\nowner: o\n${rest}\n---\n`;
    const issues = await lintOf(
      write({
        "tether.config.yaml": CONFIG,
        "decisions/a.md": decision("DEC-1", "status: superseded\nreplaced_by: DEC-9\nassumptions: []"),
        "decisions/b.md": decision("DEC-1", "status: accepted\nassumptions: []"),
        "decisions/c.md": "---\nstatus: proposed\ndeciders: us\n---\nAn existing record.\n",
        "decisions/d.md": decision("DEC-2", "status: superseded\nreplaced_by: DEC-1\nassumptions: []"),
        "decisions/e.md": "Prose.\n",
      }),
    );
    assert.deepEqual(issues.sort(), [
      "error DEC-1: duplicate id, also defined in decisions/a.md",
      "error DEC-1: replaced_by names DEC-9, which is not another decision",
      "warning DEC-1: accepted with no assumptions, so nothing about it is checked",
      "warning no assumptions in its frontmatter, so nothing about it is checked",
    ]);
  });
});

test("example: context-payments", async () => {
  const config = loadConfig({ cwd: resolve(here, "../examples/context-payments") });
  const loaded = await loadDecisions(config);
  assert.deepEqual(lintDecisions(config, loaded, true), []);
  const at = async (day: string) => (await assumptions(config, loaded.decisions, { today: new Date(day) })).map((i) => i.outcome);
  assert.deepEqual(await at("2027-02-01"), ["early", "manual"]);
  assert.deepEqual(await at("2027-04-01"), ["holds", "manual"]);
  assert.deepEqual(await at("2027-05-01"), ["holds", "overdue"]);
});
