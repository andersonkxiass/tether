#!/usr/bin/env node
// clone_setup for a JS monorepo with workspaces. Run by tether inside a fresh clone:
//   clone_setup: "node {root}/scripts/clone-setup.mjs {source}"
//
// Linking the whole node_modules folder would make workspace packages resolve to the original repo,
// so a mutant in one package would never reach another package that imports it. This links installed
// packages to the original, and workspace packages to their folder in the clone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

if (!process.argv[2]) {
  console.error("usage: clone-setup.mjs <original repo>");
  process.exit(2);
}
const source = realpathSync(process.argv[2]);
const clone = process.cwd();

function link(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const original = join(from, name);
    // Scopes and .bin hold links to several packages: look inside.
    if (name.startsWith("@") || name === ".bin") {
      link(original, join(to, name));
      continue;
    }
    if (!existsSync(original)) continue; // a dangling link
    const inRepo = relative(source, realpathSync(original));
    const isWorkspace = !inRepo.startsWith("..") && !inRepo.split(sep).includes("node_modules");
    symlinkSync(isWorkspace ? join(clone, inRepo) : original, join(to, name));
  }
}

// Every folder with a tracked package.json may have its own node_modules.
const manifests = execFileSync("git", ["ls-files", "-z", "package.json", "**/package.json"], { encoding: "utf8" }).split("\0").filter(Boolean);
for (const folder of new Set([".", ...manifests.map((file) => dirname(file))])) {
  const installed = join(source, folder, "node_modules");
  if (existsSync(installed)) link(installed, join(clone, folder, "node_modules"));
}
