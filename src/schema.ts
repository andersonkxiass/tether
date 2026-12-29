import { z } from "zod";

/** A single path or a list of paths; always normalized to a list. */
const pathList = z
  .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
  .transform((value) => (Array.isArray(value) ? value : [value]));

/** Preconditions shared by verifiers that run something. A failed precondition means "unavailable", never "violation". */
const preconditions = {
  /** Executables that must be on PATH. */
  requires: z.array(z.string().regex(/^[\w.+-]+$/, "must be an executable name")).optional(),
  /** Shell command that must exit 0 before the verifier runs (e.g. a database probe). Runs in the verifier's cwd. */
  available_if: z.string().min(1).optional(),
};

const commandVerifier = z
  .object({
    kind: z.literal("command"),
    /**
     * Shell command. Placeholders: `{target}` the quoted target paths, `{root}` the context root,
     * `{repo:<name>}` a configured repo's path.
     */
    run: z.string().min(1),
    /** Paths inside the target repo (or fixture) handed to the command. Default: the repo root. */
    paths: pathList.optional(),
    /** Where the command runs: the context root (default) or the root being checked (repo checkout or fixture). */
    cwd: z.enum(["context", "target"]).default("context"),
    /** Extra environment variables; values take the same placeholders as `run`. */
    env: z.record(z.string(), z.string()).optional(),
    /** Regex on the output of a passing run that means "nothing was checked" (outcome: vacuous). */
    vacuous_if: z
      .string()
      .min(1)
      .refine((value) => isRegex(value), "must be a valid regular expression")
      .optional(),
    ...preconditions,
  })
  .strict();

const ratchetVerifier = z
  .object({
    kind: z.literal("ratchet"),
    /**
     * Shell command that measures, printing a JSON object of non-negative numbers on stdout
     * (e.g. offending references per file). Same placeholders as `run`. Must exit 0.
     */
    measure: z.string().min(1),
    /** JSON file (relative to the context root) with the allowed numbers; a missing key allows 0. */
    baseline: z.string().min(1),
    paths: pathList.optional(),
    cwd: z.enum(["context", "target"]).default("context"),
    env: z.record(z.string(), z.string()).optional(),
    ...preconditions,
  })
  .strict();

const semgrepVerifier = z
  .object({
    kind: z.literal("semgrep"),
    /** Semgrep rule file, relative to the context root. */
    config: z.string().min(1),
    paths: pathList.optional(),
    ...preconditions,
  })
  .strict();

const manualVerifier = z
  .object({
    kind: z.literal("manual"),
    /** How a human checks this rule, for the record. */
    how: z.string().optional(),
  })
  .strict();

export const verifierSchema = z.discriminatedUnion("kind", [commandVerifier, ratchetVerifier, semgrepVerifier, manualVerifier]);

export const ruleSchema = z
  .object({
    id: z.string().regex(/^[A-Z][A-Z0-9]*-\d+$/, "must look like ABC-123"),
    title: z.string().min(1),
    owner: z.string().min(1),
    status: z.enum(["draft", "active", "deprecated"]),
    review_by: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
      .optional(),
    scope: z.array(z.string().min(1)).min(1),
    verifier: verifierSchema,
    fixtures: z
      .object({
        /** Directories that break the rule: the verifier must report a violation on each. */
        violating: pathList.optional(),
        /** Directories that follow the rule: the verifier must pass on each. */
        conforming: pathList.optional(),
      })
      .strict()
      .optional(),
    /**
     * Patch files (relative to the context root) that break the rule in a scratch clone of each
     * repo in scope. For verifiers that look at the whole repo and cannot run on a fixture folder.
     */
    mutants: pathList.optional(),
    /**
     * Violating fixture or mutant (as listed above) -> text the verifier must print when it flags it, so
     * that failing for another reason does not count as a catch.
     */
    expect: z.record(z.string(), z.string().min(1)).optional(),
    /**
     * Globs (relative to each repo root) whose change makes this rule worth running, for
     * `check --changed`. Default: the verifier's `paths`; with neither, any change runs it.
     */
    watch: pathList.optional(),
  })
  .strict();

/** YYYY-MM-DD and on the calendar: 2027-02-30 would otherwise compare as never due. */
const date = z.string().refine(isDate, "must be a real date, YYYY-MM-DD");

/** What a measured number must be. */
const bound = z
  .object({ min: z.number().nonnegative().optional(), max: z.number().nonnegative().optional() })
  .strict()
  .refine((b) => b.min !== undefined || b.max !== undefined, "needs min, max or both")
  .refine((b) => b.min === undefined || b.max === undefined || b.min <= b.max, "min is above max");

const bounds = z.record(z.string().min(1), bound).refine((b) => Object.keys(b).length > 0, "names no number");

/** Fields that only make sense with `measure`. */
const MEASURED_ONLY = ["data", "needs", "holds", "judge_from", "fixtures", "requires", "available_if"] as const;

export const assumptionSchema = z
  .object({
    /** Unique in its decision. */
    id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lower case words joined by '-'"),
    claim: z.string().min(1),
    /** Checked by people: what to ask or look at. */
    how: z.string().min(1).optional(),
    /** Shell command, run in the context root, that prints a JSON object of non-negative numbers. Same placeholders as a rule's `run`. */
    measure: z.string().min(1).optional(),
    /** File or folder, relative to the context root, that is `{target}` in a normal run. */
    data: z.string().min(1).optional(),
    /** Enough data for a verdict. */
    needs: bounds.optional(),
    /** The threshold. */
    holds: bounds.optional(),
    /** No verdict before this day. */
    judge_from: date.optional(),
    review_by: date,
    /** Invented data of the same shape as `data`: the measure must find the assumption broken on one, and holding on the other. */
    fixtures: z.object({ broken: pathList.optional(), holding: pathList.optional() }).strict().optional(),
    requires: preconditions.requires,
    /** Like a rule's, but only for `data`, not for fixtures: the place to refuse data that is too old. */
    available_if: preconditions.available_if,
  })
  .strict()
  .superRefine((a, ctx) => {
    const problem = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if ((a.measure === undefined) === (a.how === undefined)) {
      problem("measure", "an assumption has either measure or, when only people can check it, how");
      return;
    }
    if (a.measure === undefined) {
      for (const field of MEASURED_ONLY) if (a[field] !== undefined) problem(field, "only works with measure");
      return;
    }
    if (!a.measure.includes("{target}")) problem("measure", "must use {target}, so it can run on data and on fixtures");
    if (a.data === undefined) problem("data", "required with measure");
    if (a.holds === undefined) problem("holds", "required with measure");
    if (a.judge_from !== undefined && a.judge_from > a.review_by) problem("judge_from", "is after review_by");
  });

/** Frontmatter of a decision. Other fields are the team's own, so existing decision records can be used. */
export const decisionSchema = z.object({
  id: z.string().regex(/^[A-Z][A-Z0-9]*-\d+$/, "must look like ABC-123"),
  title: z.string().min(1),
  owner: z.string().min(1),
  status: z.enum(["draft", "accepted", "superseded"]),
  decided: date.optional(),
  /** Id of the decision that took its place. */
  replaced_by: z.string().min(1).optional(),
  assumptions: z.array(assumptionSchema),
});

const repoEntry = z.union([
  z.string().min(1),
  z
    .object({
      path: z.string().min(1),
      /**
       * Shell command run inside a fresh scratch clone before mutants are applied, e.g. to link
       * installed dependencies. `{source}` is the original repo's path, `{root}` the context root.
       */
      clone_setup: z.string().min(1).optional(),
    })
    .strict(),
]);

export const configSchema = z
  .object({
    /** Glob(s), relative to the config file, that select rule documents. */
    rules: pathList.default(["rules/**/*.md"]),
    /** Globs of decisions whose assumptions `assumptions` checks. */
    decisions: pathList.default([]),
    /** Code repos by name, paths relative to the config file. */
    repos: z.record(z.string(), repoEntry).default({}),
    index: z
      .object({ budgetTokens: z.number().int().positive().default(2000) })
      .strict()
      .default({ budgetTokens: 2000 }),
    review: z
      .object({ warnDays: z.number().int().nonnegative().default(14) })
      .strict()
      .default({ warnDays: 14 }),
    /** Globs of documents that say in their frontmatter which code they describe (`covers`). */
    docs: pathList.default([]),
    /** What an agent loads for a change, for `budget`. */
    load: z
      .object({
        /** Globs of context files every session loads, such as AGENTS.md. */
        always: pathList.default([]),
        /** `budget` exits 1 above this. */
        maxTokens: z.number().int().positive().optional(),
      })
      .strict()
      .default({ always: [] }),
    /** Globs of files, besides the ones rules name, whose change `guard` reports. */
    protect: pathList.default([]),
    /** Per-verifier-run timeout. */
    timeoutSeconds: z.number().int().positive().default(300),
    /** Markdown file, relative to the config, whose frontmatter lists the people rules can name as owner. */
    team: z.string().min(1).optional(),
  })
  .strict();

/** The part of a document's frontmatter that tether reads; other fields are the team's own. */
export const docSchema = z.object({
  /** Repo name -> globs of the code this document describes, relative to that repo. */
  covers: z.record(z.string(), pathList).optional(),
});

const slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "letters, digits, '.', '_' or '-'");

/** Frontmatter of the team file. */
export const teamSchema = z
  .object({
    people: z
      .array(
        z
          .object({
            /** What rules write in `owner`. */
            handle: slug,
            /** Rules can also name `role:<role>`. */
            roles: z.array(slug).min(1),
            /** Account per issue tracker (github, jira, clickup, ...), for tools that assign tickets. Never an email. */
            accounts: z.record(slug, z.string().min(1)).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export type RuleData = z.output<typeof ruleSchema>;
export type Verifier = z.output<typeof verifierSchema>;
export type RatchetVerifier = z.output<typeof ratchetVerifier>;
export type ConfigData = z.output<typeof configSchema>;
export type TeamData = z.output<typeof teamSchema>;
export type AssumptionData = z.output<typeof assumptionSchema>;
export type DecisionData = z.output<typeof decisionSchema>;
export type Bounds = z.output<typeof bounds>;

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function isRegex(value: string): boolean {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}

export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${where}: ${issue.message}`;
  });
}
