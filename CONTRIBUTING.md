# Contributing

Issues and pull requests are welcome. tether is an early preview, so for anything larger than a fix,
open an issue first: the [roadmap](ROADMAP.md) says what is planned and what is not. Report
vulnerabilities [privately](SECURITY.md).

## Setup

Node 22.18 or later runs the TypeScript sources directly; there is no build step while developing.

```sh
npm install
npm run typecheck
npm test
node src/cli.ts --help
```

The tests start many short processes, so the full run takes a minute or two. To run part of it:

```sh
node --test test/guard.test.ts
node --test --test-name-pattern="ratchet" test/tether.test.ts
```

[cases/](cases/README.md) describes what tether does as files, commands and expected output, without
using its code. A change to what a command prints or how it exits belongs there.

Semgrep tests run only when `semgrep` is on the PATH. CI runs them, on the oldest supported Node and on
the current LTS.

## What a change needs

- **A test that fails without it.** For a bug, reproduce it first. Prefer a case in `cases/`.
- **No silent pass.** When something cannot be checked, say so (`unavailable`, `skipped`, `error`, exit
  2 or 3). Never report it as clean.
- **No model in the verdict.** Agents may propose; only a deterministic check decides.
- **A stable `--json`.** Adding a field is fine. Removing, renaming or retyping one bumps
  `schemaVersion`, and [splice](https://github.com/andersonkxiass/splice) and
  [docket](https://github.com/andersonkxiass/docket) read it.
- **Docs in the same pull request.** Update the README, the `--help` text and
  [CHANGELOG.md](CHANGELOG.md), and remove the item from the roadmap if it was there.
- **Few dependencies.** tether has two at run time. Explain why a third is needed.

## Commits

One change per commit. The subject says what changes for the user; the body says why. Keep private
code, company names and personal data out of code, tests, fixtures and commit messages.

By contributing, you agree that your work is released under the [MIT license](LICENSE).
