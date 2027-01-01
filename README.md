# tether

**Mutation testing for your engineering rules.**

Your tests are green. Which of your rules would they actually notice you breaking?

You write rules for people and coding agents: "every refund is audited", "fees follow the fee table".
tether ties each rule to a check, such as a test, a Semgrep rule or a script. Then it runs that check on
code that breaks the rule on purpose, and tells you whether the check noticed.

> **Preview.** Early and changing: the config, rule format and CLI may break between 0.x versions.
> Feedback and issues are welcome.

## A check that misses

[examples/context-payments](examples/context-payments) has a rule, PAY-001: every payment handler records
an audit entry. Its check catches a handler with no `audit()` call. Now give it one more handler that
breaks the rule, with the call commented out:

```ts
export async function handlePayout(req: { amountCents: number }) {
  // audit("payout", { amount: req.amountCents });
  return { paid: req.amountCents };
}
```

```
$ tether gaps --rule PAY-001
GAP  PAY-001 Every payment handler records an audit entry
       ✓ fixtures/pay-001/violating: violation
       ✗ fixtures/pay-001/violating-commented-out: pass  <- expected violation
       ✓ fixtures/pay-001/conforming: pass

1 gap
```

The check only looks for the text `audit(`, so it passes code that audits nothing. `tether gaps` finds
that before you rely on the check. Broken code can be a small folder like this one, or a patch that
tether applies to a scratch clone of your repo; the original is never changed.

## Getting started

Install it (Node 22.18+, Linux or macOS):

```sh
npm install -g @andersonk/tether     # the command is `tether`
```

Then, in the folder that holds your code repos:

```sh
tether init my-context     # config, team file, an example rule, its verifier, two fixtures
cd my-context
tether lint                # the rule is well formed
tether gaps                # its verifier catches the violating fixture, passes the other
```

Point `repos` in `tether.config.yaml` at your code, put your team in [`TEAM.md`](#owners-and-the-team-file), run `tether check`, and replace the example with
[rules of your own](#a-rule).

## How it works

A rule written only in prose is a suggestion: agents follow it most of the time, and nobody knows
when the code stopped matching it. In tether, rules live in a *context repo*, which can cover several
code repos. Each rule names the check that enforces it, its *verifier*. tether runs the verifiers
against the code repos, and proves each one against known-bad and known-good examples.

**Principle: agents propose, deterministic tools judge.** An agent may write a rule, a verifier,
a fixture or a spec update. Only a verifier that runs decides whether the code complies.

The approach follows the idea behind [TanStack Oracles](https://tanstack.com/oracles): keep a
simple, independent model of the intended behavior, check real code against it, and test the
checks themselves by feeding them deliberate faults. tether applies that to a whole context repo
and lets each rule use the right tool: Semgrep, a test, a model-based oracle, or a script.

## Commands

| Command | What it answers | Exit 1 when |
|---|---|---|
| `tether check` | Does the code follow the rules? Runs each verifier on the repos in scope | a violation |
| `tether gaps` | Do the verifiers catch what they claim? Runs each one on its fixtures and mutants | a gap or false positive |
| `tether guard` | Did this change make the context itself weaker? Compares it with a git ref | anything that may be weaker |
| `tether assumptions` | Do the assumptions behind our decisions still hold? For a schedule, not for commits | one is broken, overdue or unproven |
| `tether init [dir]` | Starts a context repo: config, team file, one rule, its verifier and fixtures | — |
| `tether lint` | Is the registry well formed? (schema, ids, owners, scopes, refs, review dates) | any error |
| `tether coverage` | How much of the active policy is enforced, and how much is proven? (runs `gaps`) | registry errors |
| `tether ratchet` | Can ratchet baselines go down? (dry run; `--write` lowers them) | a baseline can drop, or the code is above it |
| `tether report` | How consistent is the code with the rules? One page, for people | registry errors |
| `tether map` | Which documents describe which code, and what does nothing cover? | a document maps to code that is not there |
| `tether docs` | Did the code change without the document that describes it? | a document is not accounted for |
| `tether budget` | How many tokens of context does the current change make an agent load? | over `load.maxTokens` |
| `tether index` | The compact rule list agents load instead of the rule documents | over the token budget |
| `tether rules` | Rules with their owners, verifiers and resolved repo paths, for tools built on tether | never |

Exit codes: `0` clean, `1` findings, `2` usage or config error, `3` a verifier could not run
(crashed, timed out, its tool is not installed, or the repo is not checked out). In CI that checks out
only some of the repos, name them with `--repo`.

Options: `--config <file>`, `--repo <name>` (repeatable), `--repo-path <name=dir>` (repeatable,
for CI checkouts), `--rule <id>` (repeatable: check, gaps, ratchet, rules), `--changed` /
`--base <ref>` (check, guard, docs, budget), `--suggest` (map), `--context-ref <ref>` (check), `--strict` (lint, gaps), `--write` (ratchet), `--mutant <patch>` (gaps, with one `--rule`: judge a
candidate patch without adding it to the rule), `--out <file>` (index, report),
`--format md|json` and `--since <report.json>` (report), `--json`.

`--json` output always carries `schemaVersion` (currently `1`). It is bumped on any breaking
change to the shape (a field removed, renamed or retyped); new fields do not bump it. Tools built
on tether should check it.

## A report for people

`tether report` puts the answers on one page, in Markdown or JSON: coverage, violations, gaps and
false positives, untested rules, ratchet positions, reviews, and the commits it looked at.

```sh
tether report --out report.md
tether report --format json --out report.json   # keep one per CI run
tether report --since last-week.json            # adds what changed since a saved report
```

- It runs `check`, `gaps` and every ratchet, so it takes as long as they do. It is a summary, not a
  gate: findings do not change its exit code. Use `check` and `gaps` to fail a build.
- **Proven** means the verifier caught every violating fixture and mutant in this run and flagged no
  conforming one. Having fixtures is not enough.
- A verifier that cannot run lowers the numbers, so the report lists every check that did not run.
  Quote numbers from CI, where the tools are installed; with the same commits, date and tools they
  come out the same.
- `--since` shows the numbers that moved, every check and verifier whose result changed, and ratchet
  totals. A violation whose check stopped running shows as `violation` → `unavailable`, not as fixed.
  tether keeps no history: store the JSON files where your CI keeps its artifacts.

## Running only what a change touches

`tether check --changed` runs only the rules whose files changed in each repo since `HEAD`
(working tree and untracked files included); `--base <ref>` compares with another ref, such as
`origin/main` in CI. A rule says what it cares about with `watch` globs (`**` crosses folders,
`*` stays in one); without `watch`, its verifier's `paths` are used as prefixes, and a rule with
neither runs on any change. A repo that is a plain folder, not a git work tree, has no history to
compare, so every rule on it runs.

```yaml
watch:
  - "packages/db/src/migrations/**"
  - ".squawk.toml"
```

This makes tether cheap enough for a pre-commit hook or an agent hook. As an agent `Stop` hook,
map only exit 1 (a violation) to the hook's blocking code, so an unavailable verifier does not
stop the agent on every turn:

```sh
tether check --changed >&2; [ $? -ne 1 ] || exit 2
```

## Checking code from outside its repo

The code repo needs no tether files. Keep the context in its own checkout, and point it at any checkout
of the code, such as a branch in a worktree, with `--repo-path`:

```sh
git -C ../app worktree add ../app-review origin/some-branch    # the code to judge
tether check --config my-context/tether.config.yaml --repo app --repo-path app=../app-review
git -C ../app worktree remove ../app-review
```

- `--repo-path` starts from the folder you are in; paths in the config start from the config's folder.
  When the context is checked out somewhere else, `../app` is a different place, so pass `--repo-path`
  for each repo that its rules use.
- In a rule, write `{target}` or `{repo:<name>}`, which follow `--repo-path`. A verifier that
  finds the code by its own path or git ref does not, and may judge other code than the one you named.
- The context can also be a folder on another branch of the code repo. Give that branch a worktree and
  use its config: `git worktree add ../rules rules-branch`, then
  `tether check --config ../rules/my-context/tether.config.yaml --repo-path app=.`
- The commit reported for the context is the one of the config's checkout, and the commit of each repo is
  the one at its `--repo-path`. `Context-Ref` names the context, not the code.

## Protecting the judge

Whoever can edit the context repo can make `tether check` pass by weakening a rule instead of fixing
the code. Three things make that visible or impossible:

**Report it.** On a pull request to the context repo, `tether guard` compares the context with where
the branch started and exits 1 when protection may have been lost:

```sh
tether guard --base origin/main     # needs the full history in CI (fetch-depth: 0)
```

It reports:

- a rule that was removed, deactivated or narrowed, and a changed verifier definition
- a fixture or mutant removed or edited, and an `expect` dropped or changed
- a ratchet baseline that went up
- code that no document covers any more
- a [decision](#assumptions-behind-a-decision) that was removed, put back to draft, or superseded with
  nothing in force in its place
- an assumption that was removed or is measured another way, a looser `holds`, any change to `needs`, and a
  later `judge_from` or `review_by`. It names the number whose bound changed, not the bound
- a change to any file that a verifier or a measure is made of

It finds those files by following the paths written in the command and in the files it names, such as
`verifiers/x.mjs` and the `../models/y.json` it reads. A path that is built at run time is not found, so
list those files, and the workflow that runs tether, in the config:

```yaml
protect: ["models/**", ".github/**"]
```

`guard` cannot tell a stricter verifier from a looser one, so it reports every edit. Make it a check
that a person can override, not one that an agent can. New files outside existing fixtures are not
reported.

**Judge with rules the change cannot edit.** When the rules live in the repo they judge, a pull
request brings its own rules. Read them from the base branch instead:

```sh
tether check --context-ref origin/main
```

Config, rules, verifiers and baselines come from that commit; the code is the checkout as it is.
Only committed files are there, so a context verifier that needs installed packages reports an error
instead of a verdict. A verifier with `cwd: target` still runs scripts from the code being judged.

**Require a person.** [examples/context-payments/.github/CODEOWNERS](examples/context-payments/.github/CODEOWNERS)
covers rules, verifiers, fixtures, mutants, models, baselines and workflows. It only counts when the
branch rules require a review from code owners.

`--strict` closes one more door: `lint --strict` and `gaps --strict` fail on an active rule with no
violating fixture or mutant, instead of only warning.

## Documents and the code they describe

A document can say which code it describes, in its own frontmatter. Other fields are left alone:

```markdown
---
covers:
  backend-payments: src/payments/**     # repo name: a glob or a list, relative to that repo
---
# Payments
```

Name the documents in the config with `docs: docs/**/*.md`. For documents that live beside the code,
start the glob with the repo: `docs: "{repo:backend-payments}/docs/**/*.md"` (the quotes are needed). It
follows `--repo-path`, which a path such as `../backend-payments/docs` does not. `load.always` takes
the same form. Then:

- `tether map` lists each document with its code, and the folders that no document and no rule covers,
  largest first. A rule that looks at the whole repo covers no folder in particular, so it does not
  count. It exits 1 when a document maps to code that does not exist; uncovered code is information,
  not a failure.
- `tether map --suggest` proposes up to three links per document and repo. Paths that the document's
  text names come first, most often named first; a name that fits several files is ignored. Then comes
  code changed by the same work, at least twice: commits that name the same ticket key (`SHOP-12`), in
  any repo, or one commit that changed both when they share a repo. These are guesses, and many will be
  wrong: read both before adding one.
- `tether budget` estimates the context an agent loads for the current change: the files every session
  loads, the rule index, and the rules and documents about the changed code. `--base <ref>` counts
  everything since a ref. It does not count the code itself and cannot see what a session really uses;
  the agent's host reports that.

### Code and document change together

`tether docs --base <ref>` checks every document that covers a file the branch changed. When the
document is in the same git repo as the code, changing both in the branch is enough. When it is in
another repo, a pull request to the code cannot show that the document changed, so a commit has to say
so, with one of these trailers at the end of its message. `Docs-Unchanged` works in both cases:

```
Docs-Updated: payments-context@9bd9d24138f8
Docs-Unchanged: renames a private function
```

- `Docs-Updated` names a commit in the document's repo, and tether checks it: the commit must be in the
  branch that is checked out there, must change that document, and must be newer than the last change
  to the same code before the branch, so one old edit cannot vouch for every later change. Merge the
  document first, then name the merged commit.
- `Docs-Unchanged` needs a reason, for people to read. It speaks for its commit and the earlier ones in
  the branch. Code committed later needs its own, and `git commit --allow-empty` can add one without
  rewriting history.

In CI for the code repo, with the full history of both repos (`fetch-depth: 0`):

```sh
tether docs --config context/tether.config.yaml --repo app --repo-path app=. --base origin/main
```

It exits 1 when a document is not accounted for and 3 when it cannot tell, such as when history is
missing. If you squash pull requests, keep the trailers in the squashed message. tether shows that the
document changed, not that it is right: that takes a reviewer. `tether guard` reports a document in
the context repo that stops covering code, since that would switch this check off. It does not see a
document beside the code: there, dropping `covers` shows in the pull request that does it.

### What a change makes an agent load

```yaml
load:
  always: [AGENTS.md]     # context files every session loads
  maxTokens: 20000        # optional: budget exits 1 above this
```

## Assumptions behind a decision

A rule says what the code must do. The decision behind it may rest on something that stops being true while
every rule still passes. `tether assumptions` checks that. A broken assumption means "look at the decision
again", not "fix the code", so it is a separate command, for a scheduled job. It never changes `check`.

Name the decisions in the config with `decisions: decisions/**/*.md`:

```markdown
---
id: DEC-001
title: Retry failed card charges every night, up to 3 times
owner: team-payments
status: accepted              # draft | accepted | superseded (with replaced_by); only accepted ones run
assumptions:
  - id: recovery-rate
    claim: Retrying recovers at least one failed charge in five
    measure: node measures/recovery-rate.mjs {target}      # prints a JSON object of numbers
    data: data/charge-retries                              # {target} in a normal run
    needs: { retried_charges: { min: 200 } }               # enough data for a verdict
    holds: { recovered_pct: { min: 20 } }                  # min, max or both
    judge_from: 2027-03-01                                 # optional: no verdict before
    review_by: 2027-06-30                                  # required
    fixtures:                                              # invented data that the measure must get right
      broken: fixtures/dec-001/recovery-rate/broken
      holding: fixtures/dec-001/recovery-rate/holding
  - id: customers-accept-retries                           # only people can judge this one
    claim: Customers prefer a retry to an email asking for a new card
    how: Ask support for complaints about repeated charges
    review_by: 2027-04-30
---
```

| Outcome | Exit | |
|---|---|---|
| `holds`, `manual`, `early` | 0 | `early`: before `judge_from`, so only the fixtures ran |
| `not-enough-data` | 0 | `needs` is not met. Always listed, and `overdue` after `review_by` |
| `broken`, `overdue`, `unproven` | 1 | `unproven`: the measure got a fixture wrong, so its verdict does not count |
| `unavailable`, `error` | 3 | could not measure; a number the measure does not print is an error, not 0 |

**Measured values stay out of the output.** They are often private, and CI logs are not. Text and `--json`
give the id, the outcome, the owner, the file and the names of the numbers out of bounds. `--show-values`
adds the claim, the numbers and what the measure printed. Keep it out of CI, export totals instead of
customer rows, keep `data` out of git, and never copy fixtures from production.

`requires` and `available_if` work as they do for a verifier, except that `available_if` is only for the real
data: use it to refuse an export that is too old.

The easy way to make a broken assumption go away is to lower its threshold, so run `tether guard` on pull
requests: it reports that, and any change to the measure or its fixtures. A new claim is prose to `guard`,
and is not reported. Keep decisions in the context repo: `guard` compares only that, so a change to one that
`decisions` finds in a code repo is not reported.

## Which context a check used

`check` and `gaps` report the commit of the context repo and of each code repo they looked at,
marking uncommitted changes (`provenance` in `--json`). When the context is clean, `check` ends
with a trailer for the code repo's PR or commit message, so a change records the rules it was
checked against:

```
Context-Ref: payments-context@9bd9d24138f8
```

## A rule

A rule is a Markdown file with frontmatter. Files without frontmatter are prose and are not
enforced.

```markdown
---
id: PAY-003
title: Fees follow the fee table in models/fee-table.json
owner: team-payments
status: active            # draft | active | deprecated (only active rules run)
review_by: 2027-03-31     # overdue = lint error
scope: [backend-payments] # repo names from tether.config.yaml
verifier:
  kind: command           # command | semgrep | manual
  run: node verifiers/fee-table-oracle.mjs {target}
  paths: src/payments/fees.ts
fixtures:
  violating:              # each must make the verifier report a violation
    - fixtures/pay-003/violating-card-boundary
    - fixtures/pay-003/violating-boleto-rate
  conforming: fixtures/pay-003/conforming   # must pass
---
Why the rule exists, for people. Keep it short: the verifier carries the detail.
```

Verifier kinds:

- `command`: a shell command. Placeholders: `{target}` the quoted target paths, `{root}` the
  context root, `{repo:<name>}` a configured repo's path, safe with or without quotes around it.
  Contract: exit `0` pass, `1` violation,
  anything else error. Options:
  - `cwd: target` runs it in the root being checked (repo checkout or fixture) instead of the
    context root; use it to wrap a repo's own scripts. `{target}` is then optional.
  - `env`: extra environment variables, with the same placeholders as plain paths (no shell quotes).
  - `vacuous_if`: a regex on the output of a passing run that means "nothing was checked" (for
    example a migration lint with no new migrations). The outcome is **vacuous**: not a failure,
    but not shown as enforcement either, and a mutant that only gets a vacuous run is a gap.
- `semgrep`: `semgrep scan` with the rules in `config`, on the targets. Reported as unavailable if
  Semgrep is not installed. A finding is a violation even under a `nosemgrep` comment, and a scan that
  had no file to read is vacuous. A file that Semgrep cannot fully parse makes the outcome an error,
  unless there is a violation too. Files that Semgrep skips do not change the outcome: `check` lists the ones that
  `.semgrepignore` leaves out (without one, Semgrep's defaults leave out folders such as `tests/`) or that
  are over 1 MB, and `--json` has them all in `skipped`. Git-ignored files are not listed.
- Preconditions (`command` and `semgrep`): `requires` lists executables that must be on PATH;
  `available_if` is a shell command that must exit 0 first (a database probe, a tool installed
  in the repo). A failed precondition reports **unavailable**, never a violation.
- `ratchet`: for debt that may only shrink. `measure` is a command (same placeholders and options
  as `command`) that prints a JSON object of non-negative numbers, such as offending references
  per file; `baseline` is a JSON file of the allowed numbers, where a missing key allows 0. Any
  key above its baseline is a violation. `tether ratchet` reports keys that dropped and
  `--write` lowers the baseline to match, removing keys that reach 0. It never raises a number,
  does nothing while any key is above its baseline, and measures every repo in scope (the
  highest count wins), so a repo that is missing never lets a baseline drop. `check` still passes
  below the baseline, and says which numbers dropped.

  ```yaml
  verifier:
    kind: ratchet
    measure: node verifiers/legacy-references.mjs {target}
    baseline: verifiers/legacy-references.baseline.json
  ```
- `manual`: checked by people; `how` records how. Counted in coverage so the share of unenforced
  policy stays visible.

`paths` are applied to the repo checkout in `check` and to each fixture in `gaps`, so fixtures
mirror the repo layout.

## Fixtures and mutants

`gaps` proves a verifier two ways:

- **Fixtures**: small folders that mirror the repo layout. Fast; right for verifiers that read
  files (a script, Semgrep).
- **Mutants**: patch files (`mutants: [mutants/x.patch]`) applied to a scratch clone of each repo
  in scope. Right for guards that look at the whole repo, use git, or load the repo's own code
  (a contract check, a ratchet, a type check). For each repo, tether clones it (`git clone
  --local`, from HEAD: uncommitted changes are not included), runs `clone_setup`, checks that the
  **clean clone passes** (otherwise its mutants are not judged: the setup or HEAD is broken), then
  applies each patch to a reset clone and expects a violation. Clones are deleted at the end;
  the original repo is only read.

By default any violation counts as a catch, even one with another cause: a mutant that breaks the
import a verifier needs may be flagged without the rule being checked. `expect` names text the output
must contain for a violating fixture or a mutant. Flagged without it, the case is a gap:

```yaml
expect:
  fixtures/pay-003/violating-card-boundary: "card 9999: expected 399, got 299"
```

Pick text that names the problem, not a path that changes between machines.

`clone_setup` is set per repo in the config, typically to link installed dependencies:

```yaml
repos:
  api:
    path: ../api
    clone_setup: "{root}/scripts/clone-setup.sh {source}"   # {source}: the original repo
```

In a JS monorepo, linking the whole `node_modules` folder makes workspace packages resolve to the
original repo, so the verifier loads the original code and every mutant passes unseen. Copy
[examples/monorepo/clone-setup.mjs](examples/monorepo/clone-setup.mjs) into the context repo: it links
installed packages to the original and workspace packages to the clone.

```yaml
clone_setup: "node {root}/scripts/clone-setup.mjs {source}"
```

It follows the links npm creates for workspaces. If a package is imported from build output that git
ignores (`dist/`), build it in `clone_setup` too: the clone only has committed files.

## Config

`tether.config.yaml` at the context repo root:

```yaml
rules: rules/**/*.md          # glob or list of globs
repos:
  backend-payments: ../backend-payments
index:
  budgetTokens: 1500
review:
  warnDays: 30                # warn this many days before review_by
timeoutSeconds: 300           # per verifier run
docs: docs/**/*.md            # optional: documents that map themselves to code
decisions: decisions/**/*.md  # optional: decisions whose assumptions `tether assumptions` checks
protect: [".github/**"]       # optional: more files `guard` watches
team: TEAM.md                 # optional: who rules can name as owner
```

### Owners and the team file

Without `team`, `owner` is free text. With it, `owner` must be a `handle` from the team file or
`role:<role>` held by at least one person, and `tether lint` reports any other owner as an error.
The team file is Markdown with the people in its frontmatter; the body is free prose:

```markdown
---
people:
  - handle: ana
    roles: [backend, payments-lead]
    accounts:                        # optional, per issue tracker, for tools that assign tickets
      github: ana-gh
      jira: 5b10ac8d82e05b22cc7d4ef5
  - handle: bo
    roles: [mobile]
---
Who does what, how to reach the team, rotation notes.
```

`tether check` names the owner of each violation, and `tether rules` the owner of each rule. A role comes
with the people who hold it: `role:backend (ana)`. `tether report` has an Owner column for violations and
reviews. `tether init` creates a team file to fill in.

`tether rules --json` adds `owners` to each rule: the people its owner resolves to, so a tool
that opens tickets for overdue reviews or violations can assign them without guessing. Keep
contact data out of it (no emails or phone numbers): every agent reads this repo.

## Example

`examples/context-payments` is a context repo for a payments workstream, and
`examples/backend-payments` a code repo with one deliberate violation (a refund handler that
skips `audit()`).

```sh
cd examples/context-payments
node ../../src/cli.ts check
node ../../src/cli.ts gaps
```

PAY-003 shows the oracle pattern: the business decision lives in `models/fee-table.json`, and
the verifier compares `computeFee` with that table on every bracket boundary plus 1000 seeded
random amounts. Its fixture `violating-card-boundary` (`<` instead of `<=`) is caught only by a
boundary input; the random inputs alone miss it.

`examples/context-self` is a context repo that is its own target (`repos: { context: . }`), with rules
about content instead of code: no ticket status copied from the tracker, shipped plans archived and
logged, no file missing from its index.

## Development

Node 22.18 or later runs the TypeScript sources directly.

```sh
npm install
npm test            # node:test (semgrep tests run only when semgrep is on PATH; CI installs it)
npm run typecheck
npm run build       # dist/, for the tether bin
```

To send a change, read [CONTRIBUTING.md](CONTRIBUTING.md). What changed: [CHANGELOG.md](CHANGELOG.md).

## Limitations

- Verifiers run through a POSIX shell (`sh`): Linux and macOS. Windows is not supported yet. WSL
  should work, but nobody has tested it.
- Version 0.x: the rule and config schema may still change between minor versions.
- Token counts are estimates (characters / 4), good for budgets, not for billing.

## Security

Command verifiers run shell commands from rule files. Treat the rule, verifier and fixture
folders like CI configuration: see [Protecting the judge](#protecting-the-judge). To report a
vulnerability, see [SECURITY.md](SECURITY.md).

## Roadmap

What comes next, and what is not planned: [ROADMAP.md](ROADMAP.md).

## Related

- tether (this repo): rules tied to deterministic verifiers, proven by fixtures and mutants.
- [splice](https://github.com/andersonkxiass/splice): proposes mutants for untested rules with Claude; tether judges each one.
- [docket](https://github.com/andersonkxiass/docket): keeps issue-tracker tickets in step with tether findings.
