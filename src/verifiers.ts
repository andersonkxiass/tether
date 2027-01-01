import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Config } from "./config.ts";
import type { RatchetVerifier, Verifier } from "./schema.ts";
import { judgeSemgrep } from "./semgrep.ts";

/**
 * pass: the verifier ran and found nothing.
 * violation: the verifier ran and reported the rule broken.
 * error: the verifier itself failed (crash, bad input, timeout).
 * unavailable: something the verifier needs is not there: a tool, a precondition or the repo itself.
 * manual: the rule is checked by people, not run.
 * vacuous: the verifier passed but had nothing to check (`vacuous_if`, or a Semgrep scan of no files).
 */
export type Outcome = "pass" | "violation" | "error" | "unavailable" | "manual" | "vacuous";

export interface SkippedFile {
  path: string;
  /** As the tool names it. */
  reason: string;
}

export interface RunResult {
  outcome: Outcome;
  /** Trimmed tool output, for the report. */
  detail: string;
  /** Worth knowing whatever the outcome: a ratchet with numbers below its baseline, or files that were not checked. */
  hint?: string;
  /** Files among the targets that the tool chose not to read. Only `semgrep` says so. */
  skipped?: SkippedFile[];
}

const MAX_DETAIL = 2000;
/** Part of MAX_DETAIL kept from the start; the rest comes from the end, where test runners print the failure. */
const HEAD_DETAIL = 800;
const TRUNCATED = "\n…(truncated)…\n";

type Runnable = Exclude<Verifier, { kind: "manual" }>;

interface Prepared {
  cwd: string;
  env: NodeJS.ProcessEnv | undefined;
  expand: (text: string) => string;
}

/**
 * Runs one verifier against absolute target paths.
 * `checkedRoot` is the root being checked: a repo checkout in `check`, a fixture in `gaps`.
 * Exit-code contract for command verifiers: 0 = pass, 1 = violation, anything else = error.
 * `onOutput` gets everything the verifier printed; `detail` may drop the middle.
 */
export async function runVerifier(verifier: Verifier, targets: string[], config: Config, checkedRoot: string, onOutput?: (text: string) => void): Promise<RunResult> {
  if (verifier.kind === "manual") return { outcome: "manual", detail: verifier.how ?? "" };
  const prepared = await prepare(verifier, targets, config, checkedRoot);
  if ("outcome" in prepared) return prepared;
  const { cwd, env, expand } = prepared;

  switch (verifier.kind) {
    case "command": {
      const ran = await exec(expand(verifier.run), null, cwd, config.timeoutMs, env);
      onOutput?.(ran.everything);
      const result = fromExit(ran);
      if (result.outcome === "pass" && verifier.vacuous_if && new RegExp(verifier.vacuous_if).test(result.detail)) {
        return { outcome: "vacuous", detail: result.detail };
      }
      return result;
    }
    case "ratchet": {
      const measured = await runMeasure(verifier, prepared, config);
      if ("outcome" in measured) return measured;
      let baseline: Counts;
      try {
        baseline = readBaseline(verifier, config);
      } catch (error) {
        return { outcome: "error", detail: (error as Error).message };
      }
      const { grew, tighter } = compareCounts(measured.counts, baseline);
      const lines = grew.map(([key, now, allowed]) => `✗ ${key}: ${now} (baseline ${allowed})`);
      const total = Object.values(measured.counts).reduce((a, b) => a + b, 0);
      lines.push(`${Object.keys(measured.counts).length} key(s), total ${total}; ${grew.length} above the baseline`);
      if (tighter.length > 0) lines.push(`${tighter.length} key(s) below the baseline: tether ratchet --write tightens it`);
      onOutput?.(lines.join("\n"));
      const detail = lines.join("\n");
      if (grew.length > 0) return { outcome: "violation", detail };
      return { outcome: "pass", detail, ...(tighter.length > 0 ? { hint: tighterHint(tighter) } : {}) };
    }
    case "semgrep": {
      const args = ["scan", "--config", resolve(config.root, verifier.config), "--error", "--json", "--disable-nosem", "--verbose", "--metrics=off", ...targets];
      const result = await exec("semgrep", args, cwd, config.timeoutMs, env);
      if (result.missing) return { outcome: "unavailable", detail: "semgrep is not installed (https://semgrep.dev/docs/getting-started/)" };
      if (result.timedOut) return fromExit(result);
      const judged = judgeSemgrep(result.code, result.stdout, result.everything, cwd, checkedRoot);
      onOutput?.(judged.detail);
      return { ...judged, detail: trim(judged.detail) };
    }
  }
}

/** Resolves cwd and env and checks preconditions. Returns a result instead when the verifier cannot run. */
async function prepare(verifier: Runnable, targets: string[], config: Config, checkedRoot: string): Promise<Prepared | RunResult> {
  const cwd = "cwd" in verifier && verifier.cwd === "target" ? checkedRoot : config.root;
  let env: NodeJS.ProcessEnv | undefined;
  let expand: (text: string) => string;
  try {
    expand = expander(targets, config);
    if ("env" in verifier && verifier.env) {
      env = { ...process.env, ...Object.fromEntries(Object.entries(verifier.env).map(([k, v]) => [k, expander(targets, config, true)(v)])) };
    }
  } catch (error) {
    return { outcome: "error", detail: (error as Error).message };
  }
  for (const executable of verifier.requires ?? []) {
    const probe = await exec(`command -v ${executable}`, null, cwd, config.timeoutMs, env);
    if (probe.code !== 0) return { outcome: "unavailable", detail: `${executable} is not installed` };
  }
  if (verifier.available_if) {
    const command = expand(verifier.available_if);
    const probe = await exec(command, null, cwd, config.timeoutMs, env);
    if (probe.code !== 0) return { outcome: "unavailable", detail: `precondition failed: ${command}\n${trim(probe.output)}`.trim() };
  }
  return { cwd, env, expand };
}

/** Numbers per key, as a ratchet's measure prints them and its baseline stores them. */
export type Counts = Record<string, number>;

/** Runs a ratchet's measure command on one root (repo checkout or fixture). */
export async function measure(verifier: RatchetVerifier, targets: string[], config: Config, checkedRoot: string): Promise<{ counts: Counts } | RunResult> {
  const prepared = await prepare(verifier, targets, config, checkedRoot);
  if ("outcome" in prepared) return prepared;
  return runMeasure(verifier, prepared, config);
}

async function runMeasure(verifier: RatchetVerifier, prepared: Prepared, config: Config): Promise<{ counts: Counts } | RunResult> {
  const result = await exec(prepared.expand(verifier.measure), null, prepared.cwd, config.timeoutMs, prepared.env);
  if (result.timedOut) return { outcome: "error", detail: `measure timed out\n${trim(result.output)}`.trim() };
  if (result.code !== 0) return { outcome: "error", detail: `measure exited ${result.code ?? "signal"}\n${trim(result.output)}`.trim() };
  try {
    return { counts: parseCounts(result.stdout, "measure output") };
  } catch (error) {
    return { outcome: "error", detail: `${(error as Error).message}\n${trim(result.output)}`.trim() };
  }
}

export function readBaseline(verifier: RatchetVerifier, config: Config): Counts {
  const file = resolve(config.root, verifier.baseline);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`baseline not found: ${verifier.baseline}`);
  }
  return parseCounts(text, verifier.baseline);
}

export function parseCounts(text: string, what: string): Counts {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${what} is not JSON`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${what} must be a JSON object of numbers`);
  for (const [key, n] of Object.entries(value)) {
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error(`${what}: "${key}" must be a non-negative number`);
  }
  return value as Counts;
}

/** Keys above the baseline (a violation) and keys below it (room to tighten). A missing key counts as 0. */
export function compareCounts(now: Counts, baseline: Counts): { grew: Array<[string, number, number]>; tighter: Array<[string, number, number]> } {
  const keys = [...new Set([...Object.keys(now), ...Object.keys(baseline)])].sort();
  const grew: Array<[string, number, number]> = [];
  const tighter: Array<[string, number, number]> = [];
  for (const key of keys) {
    const n = now[key] ?? 0;
    const allowed = baseline[key] ?? 0;
    if (n > allowed) grew.push([key, n, allowed]);
    else if (n < allowed) tighter.push([key, n, allowed]);
  }
  return { grew, tighter };
}

const MAX_HINT_KEYS = 3;

/** One repo is not enough to say the baseline can drop: `ratchet` takes the highest count of every repo in scope. */
function tighterHint(tighter: Array<[string, number, number]>): string {
  const shown = tighter.slice(0, MAX_HINT_KEYS).map(([key, now, allowed]) => `${key} ${allowed} -> ${now}`);
  const rest = tighter.length > MAX_HINT_KEYS ? ` and ${tighter.length - MAX_HINT_KEYS} more` : "";
  return `below the baseline: ${shown.join(", ")}${rest}. \`tether ratchet\` shows whether it can go down`;
}

/**
 * Replaces {target}, {root} and {repo:<name>} in a shell command, or with `raw` in text no shell
 * parses, such as env values. Throws on a repo name the config does not know.
 */
function expander(targets: string[], config: Config, raw = false): (text: string) => string {
  return (text) =>
    text.replace(/\{target\}|\{root\}|\{repo:([^}]+)\}/g, (placeholder, name: string | undefined, offset: number) => {
      if (placeholder === "{target}") return raw ? targets.join(" ") : targets.map(shellQuote).join(" ");
      if (placeholder === "{root}") return raw ? config.root : shellQuote(config.root);
      const path = config.repos.get(name!);
      if (!path) throw new Error(`{repo:${name}}: repo "${name}" is not configured`);
      return raw ? path : quoteFor(path, quotingAt(text, offset));
    });
}

type Quoting = "none" | "single" | "double";

/**
 * Makes a path literal where a command puts it. A plain path is left alone, and quotes the rule already
 * wrote around the placeholder are kept, so `{repo:x}/f`, `"{repo:x}/f"` and `'{repo:x}/f'` all work.
 */
function quoteFor(path: string, quoting: Quoting): string {
  if (/^[\w./:@%+,-]+$/.test(path)) return path;
  if (quoting === "single") return path.replaceAll("'", `'\\''`);
  if (quoting === "double") return path.replace(/[\\"$`]/g, "\\$&");
  return shellQuote(path);
}

/** The shell quoting in effect at a position of a command. `$(...)` and backticks start afresh inside quotes. */
export function quotingAt(command: string, position: number): Quoting {
  const open: Array<'"' | "(" | "`"> = [];
  for (let i = 0; i < position; i++) {
    const c = command[i]!;
    const inside = open.at(-1);
    if (c === "\\") i++;
    else if (c === "`") inside === "`" ? open.pop() : open.push("`");
    else if (c === "$" && command[i + 1] === "(") {
      open.push("(");
      i++;
    } else if (c === '"') inside === '"' ? open.pop() : open.push('"');
    else if (inside === '"') continue;
    else if (c === "(") open.push("(");
    else if (c === ")" && inside === "(") open.pop();
    else if (c === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1 || end >= position) return "single";
      i = end;
    } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(command[i - 1]!))) {
      const end = command.indexOf("\n", i);
      if (end === -1 || end >= position) return "none";
      i = end;
    }
  }
  return open.at(-1) === '"' ? "double" : "none";
}

function fromExit(result: ExecResult): RunResult {
  const detail = trim(result.output);
  if (result.timedOut) return { outcome: "error", detail: `timed out\n${detail}`.trim() };
  if (result.code === 0) return { outcome: "pass", detail };
  if (result.code === 1) return { outcome: "violation", detail };
  return { outcome: "error", detail: `exit ${result.code ?? "signal"}\n${detail}`.trim() };
}

export interface ExecResult {
  code: number | null;
  /** stdout and stderr interleaved, middle dropped when long: for reports. */
  output: string;
  /** stdout and stderr interleaved, whole. */
  everything: string;
  /** stdout alone, for machine-readable output. */
  stdout: string;
  missing: boolean;
  timedOut: boolean;
}

/** Runs a shell command (args === null) or an executable with args. Never throws. */
export function exec(command: string, args: string[] | null, cwd: string, timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<ExecResult> {
  return new Promise((done) => {
    const child =
      args === null
        ? spawn(command, { cwd, env, shell: true, stdio: ["ignore", "pipe", "pipe"] })
        : spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let head = "";
    let tail = "";
    let dropped = false;
    const stdout: Buffer[] = [];
    const all: Buffer[] = [];
    let timedOut = false;
    const append = (chunk: Buffer) => {
      all.push(chunk);
      const text = chunk.toString("utf8");
      const room = MAX_DETAIL * 4 - head.length;
      head += text.slice(0, room);
      tail += text.slice(room);
      if (tail.length > MAX_DETAIL * 4) {
        tail = tail.slice(-MAX_DETAIL * 4);
        dropped = true;
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.push(chunk);
      append(chunk);
    });
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      done({ code: null, output: error.message, everything: error.message, stdout: "", missing: error.code === "ENOENT", timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const output = dropped ? `${head}${TRUNCATED}${tail}` : head + tail;
      done({ code, output, everything: Buffer.concat(all).toString("utf8"), stdout: Buffer.concat(stdout).toString("utf8"), missing: false, timedOut });
    });
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function trim(text: string): string {
  const clean = text.trim();
  if (clean.length <= MAX_DETAIL) return clean;
  return `${clean.slice(0, HEAD_DETAIL)}${TRUNCATED}${clean.slice(HEAD_DETAIL - MAX_DETAIL)}`;
}
