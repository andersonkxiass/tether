import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** Runs the cases in cases/*.yaml, whose format is described in cases/README.md. Imports nothing from src/. */

type Files = Record<string, string | null>;
type Text = string | { contains?: string | string[]; lacks?: string | string[] };
interface Step {
  in?: string;
  write?: Files;
  edit?: Record<string, Record<string, string>>;
  copy?: Record<string, string>;
  link?: Record<string, string>;
  git?: string | string[];
  commit?: string;
  files?: Files;
  amend?: boolean;
  as?: string;
  read?: string;
  text?: Text;
  run?: string;
  exit?: number;
  json?: unknown;
  stdout?: Text;
  stderr?: Text;
}
export interface Case {
  name: string;
  needs?: string[];
  files?: Files;
  steps: Step[];
}
export interface CaseFile {
  about: string;
  files?: Files;
  cases: Case[];
}

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** Step kind -> the other keys it takes. A key that is not here is a typo, and a typo must not pass. */
const STEPS: Record<string, string[]> = {
  write: ["in"],
  edit: ["in"],
  copy: ["in"],
  link: ["in"],
  git: ["in", "as", "stdout"],
  commit: ["in", "files", "amend", "as"],
  read: ["in", "text", "json"],
  run: ["in", "exit", "json", "stdout", "stderr"],
};
const keysOf = (value: object, allowed: string[], where: string) => {
  for (const key of Object.keys(value)) assert.ok(allowed.includes(key), `${where}: unknown key "${key}"; known: ${allowed.join(", ")}`);
};
const list = (value: string | string[] | undefined) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

export function readCases(path: string): CaseFile {
  const file = parse(readFileSync(path, "utf8"), { merge: true }) as CaseFile;
  validate(file, path);
  return file;
}

export function validate(file: CaseFile, path: string): void {
  keysOf(file, ["about", "files", "cases"], path);
  assert.ok(file.cases?.length > 0, `${path}: no cases`);
  const names = new Set<string>();
  for (const item of file.cases) {
    const where = `${path}: ${item.name}`;
    keysOf(item, ["name", "needs", "files", "steps"], where);
    assert.ok(item.name && !names.has(item.name), `${where}: missing or repeated name`);
    names.add(item.name);
    assert.ok(item.steps?.some((s) => s.run !== undefined), `${where}: runs nothing`);
    for (const step of item.steps) {
      const kinds = Object.keys(STEPS).filter((kind) => step[kind as keyof Step] !== undefined);
      assert.equal(kinds.length, 1, `${where}: a step is exactly one of ${Object.keys(STEPS).join(", ")}, got ${JSON.stringify(step)}`);
      keysOf(step, [kinds[0]!, ...STEPS[kinds[0]!]!], where);
      if (step.run !== undefined) assert.equal(typeof step.exit, "number", `${where}: "run: ${step.run}" needs an exit code`);
      if (step.read !== undefined) assert.ok(step.text !== undefined || step.json !== undefined, `${where}: "read: ${step.read}" needs text or json`);
      for (const text of [step.stdout, step.stderr, step.text]) {
        if (typeof text === "object") {
          keysOf(text, ["contains", "lacks"], where);
          // As YAML, `contains: 5` is a number, and an empty text is in every output.
          for (const part of [...list(text.contains), ...list(text.lacks)]) assert.ok(typeof part === "string" && part !== "", `${where}: contains and lacks take text`);
        }
      }
    }
  }
}

// Cases start tether hundreds of times. Node reuses compiled code from here; other programs ignore it.
const compiled = mkdtempSync(join(tmpdir(), "tether-compiled-"));
process.on("exit", () => rmSync(compiled, { recursive: true, force: true }));

/** The program under test: $TETHER, split on spaces, or the TypeScript source. */
export const program = process.env.TETHER ? process.env.TETHER.split(" ").filter(Boolean) : [process.execPath, join(project, "src/cli.ts")];

const installed = new Map<string, boolean>();
export const missingTools = (item: Case) =>
  (item.needs ?? []).filter((tool) => {
    if (!installed.has(tool)) installed.set(tool, spawnSync(tool, ["--version"]).status === 0);
    return !installed.get(tool);
  });

export async function runCase(shared: Files, item: Case, command: string[] = program): Promise<void> {
  // Real path: tether prints absolute paths, and the temp folder is a link on macOS.
  const base = realpathSync(mkdtempSync(join(tmpdir(), "tether-case-")));
  const root = join(base, "root");
  const tmp = join(base, "tmp");
  const home = join(base, "home");
  for (const dir of [root, tmp, home]) mkdirSync(dir);
  const now = Date.now();
  const saved = new Map<string, string>([["root", root], ["project", project]]);
  const fill = (text: string) =>
    text.replace(/\$\{(?:today([+-]\d+)?|(\w+)(?::(\d+))?)\}/g, (all, days: string | undefined, name: string | undefined, length: string | undefined) => {
      if (name === undefined) return new Date(now + Number(days ?? 0) * 86_400_000).toISOString().slice(0, 10);
      const value = saved.get(name);
      assert.ok(value !== undefined, `nothing is saved as ${all}`);
      return length ? value.slice(0, Number(length)) : value;
    });
  const fillAll = (value: unknown): unknown => {
    if (typeof value === "string") return fill(value);
    if (Array.isArray(value)) return value.map(fillAll);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillAll(v)]));
    return value;
  };
  const write = (dir: string, files: Files) => {
    for (const [path, content] of Object.entries(files)) {
      const file = join(dir, fill(path));
      if (content === null) {
        assert.ok(existsSync(file), `cannot delete ${path}: it is not there`);
        rmSync(file, { recursive: true });
      } else {
        assert.equal(typeof content, "string", `${path}: a file's content is text`);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, fill(content));
      }
    }
  };
  // Nothing from this computer's git settings, and nothing that would make git ask.
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TMPDIR: tmp, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", SEMGREP_SEND_METRICS: "off", NODE_COMPILE_CACHE: compiled };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "NODE_TEST_CONTEXT"]) delete env[name];
  // Commits get rising dates, so "older" does not depend on how fast the case runs.
  let clock = 1_800_000_000;
  const git = (cwd: string, args: string[]) => {
    clock += 60;
    const date = `${clock} +0000`;
    const who = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_COMMITTER_DATE: date };
    const result = spawnSync("git", ["-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8", env: { ...env, ...who } });
    assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
    return result.stdout.trimEnd();
  };

  try {
    // Merged first, so a case can leave out a shared file with null.
    write(root, Object.fromEntries(Object.entries({ ...shared, ...item.files }).filter(([, content]) => content !== null)));
    for (const [index, step] of item.steps.entries()) {
      const cwd = join(root, fill(step.in ?? "."));
      const at = `step ${index + 1}`;
      if (step.write) write(cwd, step.write);
      else if (step.copy) for (const [from, to] of Object.entries(step.copy)) cpSync(join(project, from), join(cwd, to), { recursive: true });
      else if (step.link) {
        for (const [path, to] of Object.entries(step.link)) {
          mkdirSync(dirname(join(cwd, path)), { recursive: true });
          symlinkSync(to, join(cwd, path));
        }
      } else if (step.edit) {
        for (const [path, changes] of Object.entries(step.edit)) {
          let text = readFileSync(join(cwd, path), "utf8");
          for (const [from, to] of Object.entries(changes)) {
            assert.equal(text.split(fill(from)).length, 2, `${at}: ${path} must have this exactly once: ${from}`);
            text = text.replace(fill(from), () => fill(to));
          }
          writeFileSync(join(cwd, path), text);
        }
      } else if (step.git !== undefined) {
        const out = git(cwd, (Array.isArray(step.git) ? step.git : step.git.split(" ")).map(fill));
        if (step.as) saved.set(step.as, out);
        if (step.stdout !== undefined) checkText(fillAll(step.stdout) as Text, out, `${at}: git ${step.git}`);
      } else if (step.commit !== undefined) {
        write(cwd, step.files ?? {});
        git(cwd, ["add", "-A"]);
        git(cwd, ["commit", "-q", "--allow-empty", ...(step.amend ? ["--amend"] : []), "-m", fill(step.commit)]);
        if (step.as) saved.set(step.as, git(cwd, ["rev-parse", "HEAD"]));
      } else if (step.read !== undefined) {
        const text = readFileSync(join(cwd, fill(step.read)), "utf8");
        if (step.text !== undefined) checkText(fillAll(step.text) as Text, text, `${at}: ${step.read}\n${text}`);
        const problem = step.json === undefined ? undefined : mismatch(fillAll(step.json), JSON.parse(text), step.read);
        if (problem) assert.fail(`${at}: ${problem}`);
      } else {
        const args = fill(step.run!).split(" ").filter(Boolean);
        const result = await start([...command, ...args], cwd, env);
        const shown = `${at}: tether ${args.join(" ")}\n--- exit ${result.code}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}\n---`;
        assert.equal(result.code, step.exit, `exit code of ${shown}`);
        if (step.stdout !== undefined) checkText(fillAll(step.stdout) as Text, result.stdout, `stdout of ${shown}`);
        if (step.stderr !== undefined) checkText(fillAll(step.stderr) as Text, result.stderr, `stderr of ${shown}`);
        if (step.json !== undefined) {
          let actual: unknown;
          try {
            actual = JSON.parse(result.stdout);
          } catch {
            assert.fail(`stdout is not JSON: ${shown}`);
          }
          const problem = mismatch(fillAll(step.json), actual);
          if (problem) assert.fail(`${problem}\n${shown}`);
        }
        // Semgrep leaves files of its own there.
        if (!item.needs?.includes("semgrep")) assert.deepEqual(readdirSync(tmp), [], `left files in the temp folder: ${shown}`);
      }
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** Not spawnSync: cases run several at a time. */
function start([bin, ...args]: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(bin!, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (part: string) => (stdout += part));
    child.stderr.setEncoding("utf8").on("data", (part: string) => (stderr += part));
    child.on("error", fail).on("close", (code) => done({ code, stdout, stderr }));
  });
}

function checkText(expected: Text, actual: string, where: string): void {
  if (typeof expected === "string") return assert.equal(actual.trimEnd(), expected.trimEnd(), where);
  for (const part of list(expected.contains)) assert.ok(actual.includes(part), `no ${JSON.stringify(part)} in ${where}`);
  for (const part of list(expected.lacks)) assert.ok(!actual.includes(part), `${JSON.stringify(part)} should not be in ${where}`);
}

/**
 * Why `actual` does not match, or undefined. Objects may have more fields than expected, since new
 * fields are not a breaking change; lists must have the same length and order. `$` keys: see cases/README.md.
 */
export function mismatch(expected: unknown, actual: unknown, at = "json"): string | undefined {
  const show = (value: unknown) => JSON.stringify(value) ?? "nothing";
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${at}: expected a list, got ${show(actual)}`;
    if (actual.length !== expected.length) return `${at}: expected ${expected.length} item(s), got ${show(actual)}`;
    for (const [i, value] of expected.entries()) {
      const problem = mismatch(value, actual[i], `${at}[${i}]`);
      if (problem) return problem;
    }
    return undefined;
  }
  if (expected === null || typeof expected !== "object") return expected === actual ? undefined : `${at}: expected ${show(expected)}, got ${show(actual)}`;

  const [key, ...more] = Object.keys(expected);
  if (key?.startsWith("$")) {
    assert.equal(more.length, 0, `${at}: ${key} stands alone`);
    const value = (expected as Record<string, unknown>)[key];
    switch (key) {
      case "$absent":
        return actual === undefined ? undefined : `${at}: expected no such field, got ${show(actual)}`;
      case "$contains":
      case "$lacks": {
        assert.ok(list(value as string | string[]).every((part) => part !== ""), `${at}: an empty text is in every text`);
        if (typeof actual !== "string") return `${at}: expected text, got ${show(actual)}`;
        const wrong = list(value as string | string[]).find((part) => actual.includes(part) !== (key === "$contains"));
        return wrong === undefined ? undefined : `${at}: ${show(actual)} ${key === "$contains" ? "lacks" : "contains"} ${show(wrong)}`;
      }
      case "$only": {
        const problem = mismatch(value, actual, at);
        if (problem) return problem;
        const extra = Object.keys(actual as object).filter((name) => !Object.hasOwn(value as object, name));
        return extra.length === 0 ? undefined : `${at}: unexpected ${extra.join(", ")}`;
      }
      case "$unordered": {
        if (!Array.isArray(actual)) return `${at}: expected a list, got ${show(actual)}`;
        const left = [...actual];
        for (const want of value as unknown[]) {
          const found = left.findIndex((candidate) => !mismatch(want, candidate, at));
          if (found < 0) return `${at}: no item matches ${show(want)} in ${show(left)}`;
          left.splice(found, 1);
        }
        return left.length === 0 ? undefined : `${at}: unexpected ${show(left)}`;
      }
      case "$some": {
        if (!Array.isArray(actual)) return `${at}: expected a list, got ${show(actual)}`;
        const missing = (value as unknown[]).find((want) => !actual.some((candidate) => !mismatch(want, candidate, at)));
        return missing === undefined ? undefined : `${at}: no item matches ${show(missing)} in ${show(actual)}`;
      }
      default:
        assert.fail(`${at}: unknown matcher ${key}`);
    }
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return `${at}: expected an object, got ${show(actual)}`;
  for (const [name, value] of Object.entries(expected)) {
    const problem = mismatch(value, (actual as Record<string, unknown>)[name], `${at}.${name}`);
    if (problem) return problem;
  }
  return undefined;
}
