import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_FILE } from "./config.ts";

/**
 * Starter files: a config, one rule with a working verifier, and fixtures that prove it, so
 * `lint` and `gaps` pass on the first run and show the whole loop.
 */
const FILES: Record<string, string> = {
  [CONFIG_FILE]: `# tether: rules in this repo, each tied to a check that runs against the code repos below.
rules: rules/**/*.md
repos:
  # Name each code repo and where it is checked out, relative to this file.
  # In CI, point at another checkout with --repo-path app=<dir>.
  app: ../app
index:
  budgetTokens: 2000
review:
  warnDays: 14
# Who rules can name as owner. Without this line, owner is free text.
team: TEAM.md
`,
  "TEAM.md": `---
people:
  # A rule's owner is a handle, or role:<role> for everyone with that role.
  - handle: your-name
    roles: [maintainer]
    # accounts: { github: your-login }   # optional: for tools that assign tickets, such as docket
---
# Team

Replace the example with your team. \`tether lint\` reports a rule whose owner is not here. Keep emails
and phone numbers out: every agent reads this repo.
`,
  "rules/README.md": `# Rules

A file here with frontmatter is a rule: it names the verifier that enforces it and the fixtures
that prove the verifier catches a break. Prose without frontmatter is context, not enforced.

- \`tether lint\`: is every rule well formed?
- \`tether gaps\`: does each verifier catch its violating fixtures and pass its conforming ones?
- \`tether check\`: does the code in each repo follow the rules?
`,
  "rules/ex-001-release-blockers.md": `---
id: EX-001
title: Code marked RELEASE-BLOCKER is not merged
owner: role:maintainer
status: active
scope: [app]
verifier:
  kind: command
  run: node verifiers/no-release-blocker.mjs {target}
  paths: src
watch: "src/**"
fixtures:
  violating: fixtures/ex-001/violating
  conforming: fixtures/ex-001/conforming
---
A RELEASE-BLOCKER comment marks work that must not ship. Replace this example with a rule of
your own: write the verifier, then a fixture that breaks the rule and one that follows it.
`,
  "verifiers/no-release-blocker.mjs": `#!/usr/bin/env node
// EX-001: no source file contains a RELEASE-BLOCKER marker.
// Exit codes, as tether expects: 0 pass, 1 violation, 2 error.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const roots = process.argv.slice(2);
if (roots.length === 0) {
  console.error("usage: no-release-blocker.mjs <dir>...");
  process.exit(2);
}
const found = [];
const walk = (path) => {
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    console.error(\`cannot read \${path}: \${error.message}\`);
    process.exit(2);
  }
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) if (entry !== "node_modules" && !entry.startsWith(".")) walk(join(path, entry));
  } else if (readFileSync(path, "utf8").includes("RELEASE-BLOCKER")) {
    found.push(path);
  }
};
roots.forEach(walk);
for (const file of found) console.log(\`RELEASE-BLOCKER in \${file}\`);
process.exit(found.length > 0 ? 1 : 0);
`,
  "fixtures/ex-001/violating/src/checkout.js": `export function total(items) {
  // RELEASE-BLOCKER: taxes are not applied yet
  return items.reduce((sum, item) => sum + item.price, 0);
}
`,
  "fixtures/ex-001/conforming/src/checkout.js": `export function total(items) {
  return items.reduce((sum, item) => sum + item.price + item.tax, 0);
}
`,
};

export class InitError extends Error {}

/** Writes the starter files into `dir`. Refuses to touch a folder that already has a config. */
export function init(dir: string): string[] {
  if (existsSync(join(dir, CONFIG_FILE))) throw new InitError(`${join(dir, CONFIG_FILE)} already exists`);
  const clashes = Object.keys(FILES).filter((file) => existsSync(join(dir, file)));
  if (clashes.length > 0) throw new InitError(`would overwrite: ${clashes.join(", ")}`);
  for (const [file, content] of Object.entries(FILES)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  return Object.keys(FILES);
}
