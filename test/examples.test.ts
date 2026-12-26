import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const examples = resolve(dirname(fileURLToPath(import.meta.url)), "../examples");
const cli = resolve(examples, "../src/cli.ts");
const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tether-example-"));
  temps.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("context-self: lints clean, passes its own rules, and every verifier is proven", () => {
  for (const args of [["lint", "--strict"], ["check"], ["gaps", "--strict"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: join(examples, "context-self"), encoding: "utf8" });
    assert.equal(result.status, 0, `${args.join(" ")}\n${result.stdout}${result.stderr}`);
  }
});

describe("monorepo clone_setup", () => {
  test("a mutant in a workspace package reaches the package that imports it; linking all of node_modules hides it", () => {
    const repo = folder({
      ".gitignore": "node_modules\n",
      "package.json": '{ "private": true, "workspaces": ["packages/*"] }',
      "packages/fees/package.json": '{ "name": "@acme/fees", "type": "module", "exports": "./index.js" }',
      "packages/fees/index.js": "export const fee = 1;\n",
      "packages/api/package.json": '{ "name": "@acme/api", "type": "module" }',
      "packages/api/check.js": 'import { fee } from "@acme/fees";\nimport { expected } from "installed";\nprocess.exit(fee === expected ? 0 : 1);\n',
      "node_modules/installed/package.json": '{ "name": "installed", "type": "module", "exports": "./index.js" }',
      "node_modules/installed/index.js": "export const expected = 1;\n",
    });
    // As npm lays out workspaces: a relative link from node_modules to the package's folder.
    mkdirSync(join(repo, "node_modules/@acme"));
    symlinkSync("../../packages/fees", join(repo, "node_modules/@acme/fees"));
    const git = (...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "init");
    writeFileSync(join(repo, "packages/fees/index.js"), "export const fee = 2;\n");
    const patch = git("diff");
    git("checkout", "-q", "--", ".");

    const verdict = (setup: string) => {
      const root = folder({
        "tether.config.yaml": `repos:\n  app:\n    path: '${repo}'\n    clone_setup: '${setup}'\n`,
        "fee.patch": patch,
        "rules/r.md":
          "---\nid: R-1\ntitle: fee\nowner: t\nstatus: active\nscope: [app]\nverifier: { kind: command, cwd: target, run: node packages/api/check.js }\nmutants: [fee.patch]\n---\n",
      });
      const result = spawnSync(process.execPath, [cli, "gaps", "--json"], { cwd: root, encoding: "utf8" });
      return JSON.parse(result.stdout).items[0];
    };
    const good = verdict(`node ${join(examples, "monorepo/clone-setup.mjs")} {source}`);
    assert.equal(good.verdict, "caught", JSON.stringify(good, null, 2));
    assert.equal(verdict("ln -s {source}/node_modules node_modules").verdict, "gap");
  });
});
