# Changelog

Changes that matter to people who use tether. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). In 0.x, the config, rule format and CLI may
change between minor versions.

## 0.6.0 - 2027-01-01

### Added

- `check` lists the files that Semgrep skipped because of `.semgrepignore` or their size, which a passing
  rule did not look at. The outcome does not change. In `--json` the item has `skipped`, and a `hint`.

### Fixed

- A `semgrep` verifier passed when it should not have:
  - A `nosemgrep` comment in the code hid a violation. It is now reported. **If you rely on such comments,
    `check` will exit 1**: change the Semgrep rule or its `paths` instead, where `guard` sees it.
  - A file that Semgrep could not fully parse counted as checked. The outcome is now `error`, and `check`
    exits 3, unless there is a violation too.
  - A scan with no file to read is now `vacuous`, so a violating fixture that Semgrep skips is a gap.

### Changed

- The output of a `semgrep` violation is one line per finding (`file:line: rule: message`) and the line of
  code. An `expect` that names other text from Semgrep's own output needs an update.

## 0.5.0 - 2026-12-31

### Added

- `check` says when a passing ratchet is below its baseline, and by how much. In `--json` the item has a
  `hint`.
- README: [checking code without adding tether to its repo](README.md#checking-code-from-outside-its-repo).

### Fixed

- `check` exited 0 when a repo in a rule's scope was not checked out, so a wrong path in CI looked like a
  pass. The rule is now `unavailable` instead of `skipped`, and `check` exits 3. **If your CI checks out
  only some of the repos, name them with `--repo`.** Rules that people check (`manual`) need no checkout.

## 0.4.0 - 2026-12-29

### Added

- `tether assumptions` checks whether the assumptions behind accepted decisions still hold. It runs each
  measure on fixtures first, and leaves measured values out of its output unless `--show-values` is given.
- `decisions` in the config names the decision documents, and `lint` checks them. Without it nothing changes.
- `guard` reports a decision that lost its force, an assumption that was removed or is measured another way,
  a looser threshold and a later date. In `--json` such a loss has `rule: null` and a `decision` field.

## 0.3.1 - 2026-12-29

### Added

- `check` names the owner of each violation, and `rules` the owner of each rule. A role comes with the
  people who hold it: `role:backend (ana, bo)`.
- `report` has an Owner column for violations.
- `check --json` and `report --json` items have `owner`.

### Changed

- `init` creates a team file, `TEAM.md`, and its example rule names a role from it. The team file is not
  new, but nothing pointed to it.

## 0.3.0 - 2026-12-28

### Added

- tether is on npm as [`@andersonk/tether`](https://www.npmjs.com/package/@andersonk/tether). The command
  is still `tether`.

## 0.2.1 - 2026-12-26

### Added

- `docs` and `load.always` take `{repo:<name>}/<glob>`, for documents that live beside the code. It
  follows `--repo-path`.
- `docs --json` items have `sameRepo`; `map --suggest --json` items have `commits` and `mentions`.

### Changed

- `map --suggest` proposes the code that a document names in its text first. It also counts commits that
  changed a document and code together when they share a repo, proposes single files as well as folders,
  and ranks code that everything touches lower.
- `guard` prints one line for a finding that affects many rules. Its JSON still has one entry per rule.

### Fixed

- `docs` reported a document as missing when it was changed in the same branch as the code but lived
  outside the context repo.

## 0.2.0 - 2026-12-26

### Added

- `tether report`: coverage, violations, gaps, ratchets and reviews on one page, in Markdown or JSON.
- `tether guard`: lists what may have made the context weaker since a git ref. `protect` in the config
  adds files for it to watch.
- `check --context-ref <ref>`: judges the code with the rules of another ref.
- `lint --strict` and `gaps --strict`: fail on active rules with no violating fixture or mutant.
- `tether map`: which documents describe which code (`covers` in their frontmatter, `docs` in the
  config), and the code nothing covers. `--suggest` proposes links from shared ticket keys.
- `tether docs --base <ref>`: fails when code changes without its document. Commits account for it with
  `Docs-Updated: <context>@<commit>`, which tether verifies, or `Docs-Unchanged: <reason>`.
- `tether budget`: estimates the context tokens a change makes an agent load (`load` in the config).
- `expect` in a rule: text the verifier must print for a violating fixture or mutant to count as caught.
- `report --since <report.json>`: what changed since an earlier report.
- `ratchet` verifiers, and `tether ratchet` to lower their baselines.
- `tether rules`, `--rule`, `gaps --mutant`, and `schemaVersion` in every `--json` output.
- A team file: `owner` must name a person or role from it, and `rules --json` resolves them.
- `ratchet --json` items have the totals `allowed` and `measured`; `coverage --json` rows have
  `unjudged`.
- Examples: a context repo that checks itself, `clone_setup` for a monorepo, and a CODEOWNERS file.

### Changed

- `coverage` counts a rule as **proven** only when its verifier passes `gaps`. Before, having a violating
  fixture or mutant was enough, so the number may drop. It now runs the verifiers and takes as long as
  `gaps`.
- Long verifier output keeps its end as well as its start in reports.

### Fixed

- `check --changed` skipped rules, and exited 0 on broken code, when a repo was a folder inside a larger
  git repo or a changed file had a non-ASCII name. **If you use it in a hook or CI, update and run a full
  `tether check` once.**
- A `{repo:<name>}` path with spaces or shell characters is passed as one literal path. Before, the shell
  split it or ran parts of it.
- `{root}` and `{target}` in a verifier's `env` no longer carry literal quote marks. If a verifier strips
  them, it can stop.
- `check --changed` runs every rule on a repo that is a plain folder, not a git work tree.

## 0.1.0 - 2026-12-23

First public preview: `init`, `lint`, `coverage`, `check`, `gaps` and `index`. Not tagged and not
published on npm.
