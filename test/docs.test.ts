import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, test } from "node:test";
import { cli, context, write } from "./helpers.ts";

/** Commits get rising dates, so "older" and "newer" do not depend on how fast the test runs. */
let clock = 1_800_000_000;
function git(cwd: string, ...args: string[]): string {
  clock += 60;
  const env = { ...process.env, GIT_COMMITTER_DATE: `${clock} +0000`, GIT_AUTHOR_DATE: `${clock} +0000` };
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function commit(cwd: string, message: string, files: Record<string, string> = {}): string {
  write(cwd, files);
  git(cwd, "add", "-A");
  git(cwd, "commit", "--allow-empty", "-qm", message);
  return git(cwd, "rev-parse", "HEAD");
}
function docs(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, "docs", "--json", ...(args.length ? args : ["--base", "main"])], { cwd, encoding: "utf8" });
  const data = r.stdout ? JSON.parse(r.stdout) : { items: [], problems: [] };
  return { exit: r.status, status: data.items.map((i: { status: string }) => i.status), detail: data.items.map((i: { detail: string }) => i.detail).join("\n"), ...data };
}

const PAY = "---\ncovers: { app: src/pay/** }\n---\n# Pay\n";

/** A code repo on branch `work`, and a context repo whose docs/pay.md covers src/pay. */
function pair() {
  const app = context({ "src/pay/a.ts": "1", "src/other.ts": "1" });
  git(app, "init", "-q", "-b", "main");
  const ctx = context({ "tether.config.yaml": `repos: { app: '${app}' }\ndocs: docs/*.md\n`, "docs/pay.md": PAY, "docs/x.md": "# X\n" });
  git(ctx, "init", "-q", "-b", "main");
  const oldDoc = commit(ctx, "docs");
  commit(app, "init");
  git(app, "checkout", "-qb", "work");
  return { app, ctx, oldDoc };
}

describe("docs", { concurrency: 4 }, () => {
  test("only commits to covered code need a trailer", () => {
    const { app, ctx } = pair();
    commit(app, "other", { "src/other.ts": "2" });
    assert.deepEqual([docs(ctx).exit, docs(ctx).items], [0, []]);
    commit(app, "pay", { "src/pay/a.ts": "2" });
    const result = docs(ctx);
    assert.deepEqual([result.exit, result.status, result.items[0].files], [1, ["missing"], ["src/pay/a.ts"]]);
    commit(app, "revert", { "src/pay/a.ts": "1" });
    assert.deepEqual([docs(ctx).exit, docs(ctx).items], [0, []], "changed back: nothing to document");
  });

  test("Docs-Updated passes when the named context commit changes the document", () => {
    const { app, ctx } = pair();
    const updated = commit(ctx, "pay docs", { "docs/pay.md": `${PAY}new\n` });
    commit(app, `pay\n\nDocs-Updated: ctx@${updated.slice(0, 12)}`, { "src/pay/a.ts": "2" });
    commit(app, "more", { "src/pay/b.ts": "1" });
    const result = docs(ctx);
    assert.deepEqual([result.exit, result.status], [0, ["updated"]]);
  });

  test("Docs-Updated is refused for another document, an unknown, unmerged or old commit, or a loose value", () => {
    const { app, ctx, oldDoc } = pair();
    const other = commit(ctx, "x", { "docs/x.md": "# X2\n" });
    git(ctx, "checkout", "-qb", "draft");
    const unmerged = commit(ctx, "draft", { "docs/pay.md": `${PAY}draft\n` });
    git(ctx, "checkout", "-q", "main");
    commit(app, "pay", { "src/pay/a.ts": "2" });
    const cases: Array<[string, RegExp]> = [
      [`ctx@${other}`, /does not change docs\/pay\.md/],
      ["ctx@deadbeefdead", /no such commit/],
      [`ctx@${unmerged}`, /not in the branch checked out/],
      [`ctx@${oldDoc}`, /older than the last change/],
      ["yes", /write it as/],
      ["ctx@main", /write it as/],
    ];
    for (const [value, why] of cases) {
      git(app, "commit", "--amend", "-qm", `pay\n\nDocs-Updated: ${value}`);
      const result = docs(ctx);
      assert.deepEqual([result.exit, result.status], [1, ["missing"]], value);
      assert.match(result.detail, why);
    }
  });

  test("a Docs-Updated commit cannot be used again for the next change", () => {
    const { app, ctx } = pair();
    const updated = commit(ctx, "pay docs", { "docs/pay.md": `${PAY}new\n` });
    commit(app, `pay\n\nDocs-Updated: ctx@${updated}`, { "src/pay/a.ts": "2" });
    assert.equal(docs(ctx).exit, 0);
    git(app, "checkout", "-q", "main");
    git(app, "merge", "-q", "--ff-only", "work");
    git(app, "checkout", "-qb", "next");
    commit(app, `pay again\n\nDocs-Updated: ctx@${updated}`, { "src/pay/a.ts": "3" });
    assert.match(docs(ctx).detail, /older than the last change/);
  });

  test("Docs-Unchanged needs a reason, and speaks for its commit and earlier ones only", () => {
    const { app, ctx } = pair();
    commit(app, "pay\n\nDocs-Unchanged:", { "src/pay/a.ts": "2" });
    assert.equal(docs(ctx).exit, 1, "no reason");
    commit(app, "note\n\nDocs-Unchanged: rename only");
    const result = docs(ctx);
    assert.deepEqual([result.exit, result.status, result.detail], [0, ["unchanged"], "rename only"]);
    commit(app, "later", { "src/pay/a.ts": "3" });
    assert.equal(docs(ctx).exit, 1, "code after the reason");
  });

  test("a merged branch is judged by its own commits, and work already on the base is not", () => {
    const { app, ctx } = pair();
    git(app, "checkout", "-q", "main");
    commit(app, "on main, no trailer", { "src/pay/main.ts": "1" });
    git(app, "checkout", "-q", "work");
    git(app, "merge", "-q", "--no-edit", "main");
    assert.deepEqual([docs(ctx).exit, docs(ctx).items], [0, []]);
    // As GitHub checks out a pull request: a merge of the branch into the base.
    commit(app, "pay", { "src/pay/a.ts": "2" });
    git(app, "checkout", "-q", "--detach", "main");
    git(app, "merge", "-q", "--no-ff", "--no-edit", "work");
    assert.deepEqual(docs(ctx).status, ["missing"]);
    git(app, "checkout", "-q", "work");
    git(app, "commit", "--amend", "-qm", "pay\n\nDocs-Unchanged: no new behavior");
    git(app, "checkout", "-q", "--detach", "main");
    git(app, "merge", "-q", "--no-ff", "--no-edit", "work");
    assert.deepEqual(docs(ctx).status, ["unchanged"]);
  });

  test("document and code in one git repo: changing both is enough", () => {
    const root = context({ "ctx/tether.config.yaml": "repos: { app: ../app }\ndocs: docs/*.md\n", "ctx/docs/pay.md": PAY, "app/src/pay/a.ts": "1" });
    git(root, "init", "-q", "-b", "main");
    commit(root, "init");
    git(root, "checkout", "-qb", "work");
    commit(root, "code", { "app/src/pay/a.ts": "2" });
    assert.deepEqual(docs(join(root, "ctx")).status, ["missing"]);
    commit(root, "doc", { "ctx/docs/pay.md": `${PAY}new\n` });
    assert.deepEqual(docs(join(root, "ctx")).status, ["updated"]);
  });

  test("a document beside the code, in a context repo of its own", () => {
    const { app, ctx } = pair();
    git(app, "checkout", "-q", "main");
    commit(app, "app docs", { "docs/pay.md": PAY });
    git(app, "checkout", "-q", "-B", "work");
    for (const glob of ["'{repo:app}/docs/*.md'", `../${basename(app)}/docs/*.md`]) {
      write(ctx, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: ${glob}\n` });
      git(app, "reset", "-q", "--hard", "main");
      const code = commit(app, "code", { "src/pay/a.ts": "2" });
      let result = docs(ctx);
      assert.deepEqual([result.exit, result.status, result.items[0].sameRepo], [1, ["missing"], true], glob);
      const text = spawnSync(process.execPath, [cli, "docs", "--base", "main"], { cwd: ctx, encoding: "utf8" }).stdout;
      assert.match(text, /in this branch too/);
      assert.doesNotMatch(text, /Docs-Updated/);
      git(app, "commit", "--amend", "-qm", `code\n\nDocs-Updated: app@${code}`);
      assert.equal(docs(ctx).exit, 1, "a commit that is not in the branch");
      commit(app, "doc", { "docs/pay.md": `${PAY}new\n` });
      result = docs(ctx);
      assert.deepEqual([result.exit, result.status], [0, ["updated"]], glob);
    }
  });

  test("{repo:name} follows --repo-path, and a missing repo or unknown name does not pass", () => {
    const { app, ctx } = pair();
    git(app, "checkout", "-q", "main");
    commit(app, "app docs", { "docs/pay.md": PAY });
    git(app, "checkout", "-q", "-B", "work");
    commit(app, "code and doc", { "src/pay/a.ts": "2", "docs/pay.md": `${PAY}new\n` });
    write(ctx, { "tether.config.yaml": "repos: { app: ../gone }\ndocs: '{repo:app}/docs/*.md'\n" });
    assert.deepEqual(docs(ctx, "--base", "main", "--repo-path", `app=${app}`).status, ["updated"]);
    const missing = docs(ctx);
    assert.equal(missing.exit, 1);
    assert.match(missing.issues[0].message, /repo path not found/);
    write(ctx, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: '{repo:nope}/docs/*.md'\n` });
    assert.equal(docs(ctx).exit, 2);
    write(ctx, { "tether.config.yaml": `repos: { app: '${app}' }\ndocs: 'x/{repo:app}/*.md'\n` });
    assert.equal(docs(ctx).exit, 2);
  });

  test("what cannot be judged never passes", () => {
    const { app, ctx } = pair();
    assert.equal(docs(ctx, "--repo", "app").exit, 2, "no --base");
    assert.equal(docs(ctx, "--base", "nope").exit, 3);
    write(ctx, { "docs/bad.md": "---\ncovers: { nope: src/** }\n---\n" });
    assert.equal(docs(ctx).exit, 1, "a document with broken covers");
    rmSync(join(ctx, "docs/bad.md"));
    rmSync(app, { recursive: true });
    assert.equal(docs(ctx).exit, 3, "repo missing");
    write(ctx, { "tether.config.yaml": "repos: {}\n" });
    assert.equal(docs(ctx).exit, 2, "no docs in the config");
  });

  test("guard reports covers that were dropped, not ones that moved to another document", () => {
    const { ctx } = pair();
    const losses = () => JSON.parse(spawnSync(process.execPath, [cli, "guard", "--json"], { cwd: ctx, encoding: "utf8" }).stdout).losses.map((l: { message: string }) => l.message);
    write(ctx, { "docs/pay.md": "# Pay\n" });
    assert.deepEqual(losses(), ["no document covers src/pay/** in app any more (docs/pay.md did)"]);
    write(ctx, { "docs/x.md": PAY });
    assert.deepEqual(losses(), []);
  });
});
