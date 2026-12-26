import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { uncoveredAreas } from "../src/docs.ts";

const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../src/cli.ts");
const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tether-map-"));
  temps.push(root);
  spawnSync("git", ["init", "-q"], { cwd: root });
  commit(root, "init", files);
  return root;
}
function commit(root: string, message: string, files: Record<string, string>): void {
  write(root, files);
  spawnSync("git", ["add", "-A"], { cwd: root });
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message], { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}
const run = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args, "--json"], { cwd, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr, data: r.stdout ? JSON.parse(r.stdout) : undefined };
};
const rule = (id: string, verifier: string, extra = "") => `---\nid: ${id}\ntitle: ${id}\nowner: t\nstatus: active\nscope: [app]\nverifier: ${verifier}\n${extra}---\n`;

function project(config = "") {
  const app = repo({ "src/pay/a.ts": "a", "src/pay/b.ts": "b", "src/auth/x.ts": "x", "src/auth/deep/y.ts": "y", "src/main.ts": "m", "tools/t.ts": "t", "README.md": "r" });
  const context = repo({
    "tether.config.yaml": `repos: { app: '${app}' }\ndocs: docs/**/*.md\n${config}`,
    "AGENTS.md": "x".repeat(400),
    "docs/pay.md": `---\nstatus: active\ncovers: { app: src/pay/** }\n---\n${"p".repeat(4000)}`,
    "docs/auth.md": "# Auth\n",
    "rules/1.md": rule("R-1", '{ kind: command, run: "true {target}", paths: tools }'),
    "rules/2.md": rule("R-2", "{ kind: manual }"),
  });
  return { app, context };
}

describe("map", () => {
  test("areas collapse to the highest folder with nothing covered", () => {
    const covered = new Set(["a/x/1", "b/1"]);
    assert.deepEqual(
      uncoveredAreas(["a/x/1", "a/x/2", "a/y/1", "a/y/z/2", "b/1", "c/d/1", "root"], (f) => covered.has(f)),
      [{ path: "a/y/", files: 2 }, { path: "*", files: 1 }, { path: "a/x/*", files: 1 }, { path: "c/", files: 1 }],
    );
  });

  test("lists documents, their code, and what neither a document nor a specific rule covers", () => {
    const { status, data } = run(project().context, "map");
    assert.equal(status, 0);
    assert.deepEqual(data.docs, [
      { file: "docs/auth.md", covers: [] },
      { file: "docs/pay.md", covers: [{ repo: "app", globs: ["src/pay/**"], files: 2 }] },
    ]);
    const [app] = data.repos;
    assert.deepEqual([app.files, app.byDoc, app.byRule, app.uncovered], [7, 2, 1, 4]);
    assert.deepEqual(app.areas, [{ path: "src/auth/", files: 2 }, { path: "*", files: 1 }, { path: "src/*", files: 1 }]);
  });

  test("a document about code that is gone, an unknown repo and broken frontmatter fail", () => {
    const { context } = project();
    write(context, {
      "docs/gone.md": "---\ncovers: { app: [src/pay/**, src/old/**] }\n---\n",
      "docs/repo.md": "---\ncovers: { nope: src/** }\n---\n",
      "docs/yaml.md": "---\ncovers: [\n---\n",
      "docs/shape.md": "---\ncovers: src/**\n---\n",
    });
    const { status, data } = run(context, "map");
    assert.equal(status, 1);
    assert.deepEqual(data.issues.map((i: { file: string }) => i.file).sort(), ["docs/gone.md", "docs/repo.md", "docs/shape.md", "docs/yaml.md"]);
    assert.match(JSON.stringify(data.issues), /covers src\/old\/\*\* in app, which matches no file/);
  });
});

describe("map --suggest", () => {
  test("proposes folders whose commits share at least two tickets with the document", () => {
    const { app, context } = project();
    commit(app, "SHOP-1 login", { "src/auth/x.ts": "1", "src/main.ts": "1" });
    commit(app, "SHOP-2 logout, UTF-8 names", { "src/auth/x.ts": "2" });
    commit(app, "SHOP-3 tools", { "tools/t.ts": "3" });
    commit(context, "Describe login (SHOP-1)", { "docs/auth.md": "1", "docs/pay.md": "---\ncovers: { app: src/auth/** }\n---\n1" });
    commit(context, "Describe logout\n\nSHOP-2 UTF-8", { "docs/auth.md": "2", "docs/pay.md": "---\ncovers: { app: src/auth/** }\n---\n2" });
    commit(context, "SHOP-3", { "docs/auth.md": "3" });
    const { status, data } = run(context, "map", "--suggest");
    assert.equal(status, 0);
    // Not src (one ticket), not tools (one ticket), and not for pay.md, which already covers the folder.
    assert.deepEqual(data.suggestions, [{ doc: "docs/auth.md", repo: "app", glob: "src/auth/**", tickets: ["SHOP-1", "SHOP-2"], commits: [], mentions: 0 }]);
    assert.equal(run(context, "check", "--suggest").status, 2);
  });

  test("paths the text names come first; ambiguous, covered and unknown ones do not count", () => {
    const { app, context } = project();
    write(context, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: docs/*.md\n` });
    commit(app, "SHOP-1 SHOP-2", { "src/auth/session.ts": "1", "src/auth/[id]/page.ts": "1", "lib/a/index.ts": "1", "lib/b/index.ts": "1", "tools/t.ts": "1", "test/x.ts": "1" });
    commit(context, "SHOP-1 SHOP-2", {
      "docs/names.md": "---\ncovers: { app: tools/** }\n---\nSee `session.ts:12`, (src/auth/session.ts) and [page](../src/auth/[id]/page.ts).\nNot index.ts, t.ts, gone.ts, the test folder or https://example.com/a.\n",
      "docs/folder.md": "Files in `lib/a/`, lib/a/** and a/index.ts.\n",
    });
    const found = run(context, "map", "--suggest").data.suggestions.filter((s: { mentions: number }) => s.mentions > 0).map((s: { doc: string; glob: string; mentions: number }) => [s.doc, s.glob, s.mentions]);
    assert.deepEqual(found, [["docs/folder.md", "lib/a/**", 2], ["docs/names.md", "src/auth/session.ts", 2], ["docs/names.md", "src/auth/[id]/page.ts", 1]]);
  });

  test("a file is proposed instead of the busy folder it is in", () => {
    const { app, context } = project();
    write(context, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: '{repo:app}/guide/*.md'\n` });
    commit(app, "a", { "guide/auth.md": "1", "src/auth/x.ts": "1" });
    commit(app, "b", { "guide/auth.md": "2", "src/auth/x.ts": "2" });
    commit(app, "c", { "src/auth/y.ts": "1" });
    const found = run(context, "map", "--suggest").data.suggestions.map((s: { glob: string }) => s.glob);
    assert.deepEqual(found, ["src/auth/x.ts"]);
  });

  test("documents beside the code: commits that change both count, one ticket once", () => {
    const { app, context } = project();
    write(context, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: '{repo:app}/guide/*.md'\n` });
    commit(app, "login", { "guide/auth.md": "1", "src/auth/x.ts": "1", "tools/t.ts": "1", "guide/other.md": "1" });
    commit(app, "logout", { "guide/auth.md": "2", "src/auth/x.ts": "2", "guide/other.md": "2" });
    commit(app, "SHOP-1 tools", { "guide/other.md": "3", "tools/t.ts": "3" });
    commit(app, "SHOP-1 tools again", { "guide/other.md": "4", "tools/t.ts": "4" });
    commit(app, "code alone", { "src/auth/x.ts": "5" });
    const found = run(context, "map", "--suggest").data.suggestions.map((s: { doc: string; glob: string; tickets: string[]; commits: string[] }) => [s.doc.split("/").at(-1), s.glob, s.tickets.length, s.commits.length]);
    assert.deepEqual(found, [["auth.md", "src/auth/**", 0, 2], ["other.md", "tools/**", 1, 1], ["other.md", "src/auth/**", 0, 2]]);
  });
});

describe("budget", () => {
  test("counts what every session loads, plus the rules and documents the change touches", () => {
    const { app, context } = project("load: { always: AGENTS.md, maxTokens: 1000 }\n");
    const kinds = () => {
      const { status, data } = run(context, "budget");
      return [status, data.items.map((i: { path: string }) => i.path)];
    };
    assert.deepEqual(kinds(), [0, ["AGENTS.md", "tether index"]]);
    write(app, { "tools/t.ts": "changed" });
    assert.deepEqual(kinds(), [0, ["AGENTS.md", "tether index", "rules/1.md", "rules/2.md"]]);
    write(app, { "src/pay/new.ts": "untracked" });
    assert.deepEqual(kinds(), [1, ["AGENTS.md", "tether index", "rules/1.md", "rules/2.md", "docs/pay.md"]]);
    const { data } = run(context, "budget");
    assert.equal(data.items[0].tokens, 100);
    assert.equal(data.changedFiles, 2);
    assert.equal(data.estimatedTokens, data.items.reduce((n: number, i: { tokens: number }) => n + i.tokens, 0));
  });

  test("a ref that does not exist is an error, not an empty change", () => {
    assert.equal(run(project().context, "budget", "--base", "nope").status, 2);
  });
});
