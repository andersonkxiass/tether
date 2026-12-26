# Roadmap

What is on the radar for tether, in the order we expect to do it. There are no dates: this is a
0.x preview, and the order changes with feedback. Nothing here is available yet; the
[README](README.md) describes what tether does today.

Disagree with the order, or missing something? Open an issue.

## Now: stronger proof

- **Expected signal.** `gaps` accepts any violation as a catch, even one unrelated to the mutant.
  A fixture or mutant will be able to declare text the verifier's output must contain, so it has
  to fail for the right reason.
- **Code and spec change together.** Documents can already say which code they describe (`covers`).
  Use it as a check: a change to the code without the document fails, unless the commit has a
  `Docs-Unchanged: <reason>` trailer. Open question: how a pull request in a code repo proves that
  the document changed in the context repo.
- **Sample the trailers.** List a random sample of `Docs-Unchanged` commits for a person to check.
  Many false reasons mean the trailer is being pasted by habit, or the map is too wide.

## Next: easier to adopt

- **Changes over time.** Compare two `tether report --format json` files: violations added and fixed,
  baselines lowered. CI keeps the files; tether stores nothing.

## Later

- **npm package**, so tether runs without a clone.
- **Generated mutants** (Stryker, PIT, mutmut) next to hand-written ones.
- **More verifier kinds**: ast-grep, Conftest, ArchUnit, test runners with a rule filter.
- **Drift proposals**, outside the core: when a verifier fails, an agent drafts the matching rule
  or code change for a person to review.
- **Draft rules from existing checks.** `init` reads package scripts and CI steps and writes `draft`
  rules for a person to complete.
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
