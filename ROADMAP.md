# Roadmap

What is on the radar for tether, in the order we expect to do it. There are no dates: this is a
0.x preview, and the order changes with feedback. Nothing here is available yet; the
[README](README.md) describes what tether does today.

Disagree with the order, or missing something? Open an issue.

## Now: gaps you can trust

From running `gaps` on a real monorepo whose own tests were the verifiers. Half of the faults a rule's
verifier missed were caught by another test or model in the same repo.

- **Check a miss against a wider suite.** A rule names a second, slower command, such as the full test
  suite. `gaps` runs it only on the mutants its verifier missed, and reports "caught elsewhere" apart
  from "nothing caught it". The first asks for a better verifier; the second is an unprotected rule.
- **Run `gaps` in parallel.** Rules run one at a time today. Give each worker its own clones, with a
  limit on how many run at once, since verifiers can be heavy.
- **Accept a mutant that cannot happen.** Mark it as unreachable, with a reason. Reports still list it,
  and `guard` reports a new mark, so it cannot be used to hide a gap.

## Next: documents that keep up with the code

- **Sample the trailers.** List a random sample of `Docs-Unchanged` commits for a person to check.
  Many false reasons mean the trailer is being pasted by habit, or the map is too wide.
- **Find stale references in documents.** A document, `AGENTS.md` or `CLAUDE.md` can name a file, a
  package script or a dependency that the repo no longer has. Report a name only when git history shows
  that it once existed, so an example or a planned file is not a false alarm.
- **Assumptions, step 3.** Tickets in docket for a broken or overdue assumption, then a table in `report`.
  See the [design](docs/design/assumptions.md).

## Later

- **Mutants written as rewrites.** Declare a pattern and its replacement, in the style of
  [ast-grep](https://github.com/ast-grep/ast-grep), instead of a patch file. `gaps` makes one mutant
  per match, so one line covers many places and does not go stale when the code around it moves. A
  rewrite that matches nothing is an error, never a pass.
- **Generated mutants** (Stryker, PIT, mutmut) next to hand-written ones.
- **An ast-grep verifier kind.** Judged from its report and not its exit code, as with Semgrep:
  ast-grep also exits 0 on a missing path, a file it cannot parse, or a match of a rule with no
  `severity`. None of these may pass in silence.
- **More verifier kinds**: Conftest, ArchUnit, test runners with a rule filter.
- **Drift proposals**, outside the core: when a verifier fails, an agent drafts the matching rule
  or code change for a person to review.
- **Draft rules from existing checks.** `init` reads package scripts and CI steps and writes `draft`
  rules for a person to complete.
- **Exceptions that expire.** Let a known violation stand for a while, with a reason, an owner and an
  end date. `check` and `report` show it as an exception, never as a pass; after the end date it is a
  violation again. `guard` reports a new, wider or extended one.
- **Why a rule exists.** Record the model version that made a rule necessary, so old rules can be
  tried again without it.
- **HTML report.**
- **Windows support.** Verifiers currently need a POSIX shell. First step: test and document WSL.

## Not planned

- **An LLM as judge.** Agents may propose rules, fixtures and mutants, as
  [splice](https://github.com/andersonkxiass/splice) does. The verdict stays with a deterministic
  check.
- **Deciding whether a document is true.** tether can show that a spec was touched, not that it is
  right. That takes a reviewer, or a rule with its own verifier.
