import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { Config } from "./config.ts";
import type { Verifier } from "./schema.ts";

/**
 * pass: the verifier ran and found nothing.
 * violation: the verifier ran and reported the rule broken.
 * error: the verifier itself failed (crash, bad input, timeout).
 * unavailable: the tool the verifier needs is not installed.
 * manual: the rule is checked by people, not run.
 * vacuous: the verifier passed but said it had nothing to check (`vacuous_if`).
 */
export type Outcome = "pass" | "violation" | "error" | "unavailable" | "manual" | "vacuous";

export interface RunResult {
  outcome: Outcome;
  /** Trimmed tool output, for the report. */
  detail: string;
}

const MAX_DETAIL = 2000;

/**
 * Runs one verifier against absolute target paths.
 * `checkedRoot` is the root being checked: a repo checkout in `check`, a fixture in `gaps`.
 * Exit-code contract for command verifiers: 0 = pass, 1 = violation, anything else = error.
 */
export async function runVerifier(verifier: Verifier, targets: string[], config: Config, checkedRoot: string): Promise<RunResult> {
  if (verifier.kind === "manual") return { outcome: "manual", detail: verifier.how ?? "" };

  const cwd = verifier.kind === "command" && verifier.cwd === "target" ? checkedRoot : config.root;
  let env: NodeJS.ProcessEnv | undefined;
  let expand: (text: string) => string;
  try {
    expand = expander(targets, config);
    if (verifier.kind === "command" && verifier.env) {
      env = { ...process.env, ...Object.fromEntries(Object.entries(verifier.env).map(([k, v]) => [k, expand(v)])) };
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

  if (verifier.kind === "command") {
    const result = fromExit(await exec(expand(verifier.run), null, cwd, config.timeoutMs, env));
    if (result.outcome === "pass" && verifier.vacuous_if && new RegExp(verifier.vacuous_if).test(result.detail)) {
      return { outcome: "vacuous", detail: result.detail };
    }
    return result;
  }
  const args = ["scan", "--config", resolve(config.root, verifier.config), "--error", "--quiet", "--metrics=off", ...targets];
  const result = await exec("semgrep", args, cwd, config.timeoutMs, env);
  if (result.missing) return { outcome: "unavailable", detail: "semgrep is not installed (https://semgrep.dev/docs/getting-started/)" };
  return fromExit(result);
}

/** Replaces {target}, {root} and {repo:<name>}. Throws on a repo name the config does not know. */
function expander(targets: string[], config: Config): (text: string) => string {
  return (text) =>
    text
      .replaceAll("{target}", targets.map(shellQuote).join(" "))
      .replaceAll("{root}", shellQuote(config.root))
      .replace(/\{repo:([^}]+)\}/g, (_, name: string) => {
        const path = config.repos.get(name);
        if (!path) throw new Error(`{repo:${name}}: repo "${name}" is not configured`);
        return path;
      });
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
  output: string;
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
    let output = "";
    let timedOut = false;
    const append = (chunk: Buffer) => {
      if (output.length < MAX_DETAIL * 4) output += chunk.toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      done({ code: null, output: error.message, missing: error.code === "ENOENT", timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, output, missing: false, timedOut });
    });
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function trim(text: string): string {
  const clean = text.trim();
  return clean.length > MAX_DETAIL ? `${clean.slice(0, MAX_DETAIL)}\n…(truncated)` : clean;
}
