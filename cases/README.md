# Cases

What tether does, as data: files to start from, commands to run, and the output and exit code to expect.
They import no code, so they can judge any program that claims to be tether, in any language.

```sh
npm test                                                  # the source in src/, with every other test
TETHER="/path/to/tether" node --test test/cases.test.ts   # another program
node --test --test-name-pattern="^ratchet.yaml" test/cases.test.ts   # one file
```

`TETHER` is split on spaces, so `TETHER="node dist/cli.js"` works with an absolute path.

Take what a case expects from the README or from what a user needs, never by copying what tether printed.
A copied result repeats today's bugs as if they were the requirement.

## Format

```yaml
about: What this file is about.
files:                      # in every case of this file
  tether.config.yaml: "repos: { app: ./app }\n"
cases:
  - name: a violation exits 1
    needs: [node]           # skipped when one of these is not installed
    files:                  # added to the shared ones; null leaves a shared one out
      app/a.txt: BAD
    steps:
      - { run: check --json, exit: 1, json: { items: [{ outcome: violation }] } }
```

Each case starts in an empty folder. A step is exactly one of these, and `in: <folder>` works on all of them:

| Step | Does |
|---|---|
| `run: <arguments>` | Runs tether. `exit` is required; `stdout`, `stderr` and `json` (stdout, parsed) are optional |
| `write: { path: text }` | Writes files; `null` deletes one, which must be there |
| `edit: { path: { from: to } }` | Replaces text that must be there exactly once |
| `read: <path>` | Checks a file, with `text` or `json` |
| `git: <arguments>` | Runs git, with optional `stdout`. `as: name` saves what it printed |
| `commit: <message>` | Writes its `files`, then commits everything. `amend: true` amends; `as: name` saves the commit id |
| `copy: { from: to }` | Copies a folder of this project, such as `examples` |
| `link: { path: target }` | Makes a symbolic link |

After every `run`, the runner also checks that tether left nothing in the temp folder,
except in cases that need semgrep, which leaves files of its own there.

**Text** (`stdout`, `stderr`, `text`) is the whole text, or `{ contains: ..., lacks: ... }` with one text or a list.

**JSON** may have more fields than the case names, because a new field is not a breaking change. Lists must
have the same length and order. Special values:

| Value | Matches |
|---|---|
| `{ $absent: true }` | The field is not there |
| `{ $contains: text }`, `{ $lacks: text }` | Text with, or without, one text or each of a list |
| `{ $only: { ... } }` | An object with these fields and no others |
| `{ $unordered: [...] }` | The same items in any order |
| `{ $some: [...] }` | A list with at least these items |

**Variables** work in files, arguments and expected values:

| Variable | Is |
|---|---|
| `${root}` | The case's folder |
| `${project}` | This project's folder |
| `${today}`, `${today-1}`, `${today+30}` | A UTC date. A case near a deadline stays right on any day |
| `${name}`, `${name:12}` | What `as: name` saved, or its first 12 characters |

Commits get rising dates, so "older" does not depend on how fast a case runs.

Write verifiers in plain `sh`, so that the cases need nothing else installed. Use `needs` when a case is
about another tool.
