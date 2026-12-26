# Roadmap

What is on the radar for tether, in the order we expect to do it. There are no dates: this is a
0.x preview, and the order changes with feedback. Nothing here is available yet; the
[README](README.md) describes what tether does today.

Disagree with the order, or missing something? Open an issue.

## Now: protect the judge

An agent that can edit the context repo can pass `tether check` by weakening the rules instead of
fixing the code. Today tether leaves this to review (see [Security](README.md#security)).

- **Report lost protection.** Compare the context with a base ref and fail when a change makes it
  weaker: a verifier edited, a fixture or mutant removed, a rule deleted or no longer `active`, a
  ratchet baseline raised. A person can still approve the change; it just cannot pass unnoticed.
- **Judge with the base branch's rules.** Let `check` read the context from a chosen ref, so a
  pull request in CI is not judged by the rules it edits.
- **A strict mode for unproven rules.** An active rule with no violating fixture or mutant is only
  a `lint` warning, and `gaps` reports it as `untested` and exits 0. Strict mode makes it fail.
- **CODEOWNERS guidance.** A ready-to-copy example that covers rules, verifiers, models, fixtures,
  mutants and baselines.

## Next: stronger proof

- **Expected signal.** `gaps` accepts any violation as a catch, even one unrelated to the mutant.
  A fixture or mutant will be able to declare text the verifier's output must contain, so it has
  to fail for the right reason.
- **Code and spec change together.** A map from code paths to the documents that describe them. A
  change to the code without the document fails, unless the commit has a `Docs-Unchanged: <reason>`
  trailer.
- **Sample the trailers.** List a random sample of `Docs-Unchanged` commits for a person to check.
  Many false reasons mean the trailer is being pasted by habit, or the map is too wide.
- **Code areas no rule covers.** List the code that no rule watches; once the map above exists, also
  the code with no document and the documents with no code.
- **Token estimate for a change.** Estimate what a change makes an agent load: the rules it touches
  and, with the map, the documents. tether cannot measure a live session; the agent's host does that.

## Next: easier to adopt

- **Rules about the context repo itself.** A context repo can already be its own target
  (`repos: { context: . }`). Worked examples: no tracker status copied next to ticket keys, shipped
  plans archived and listed in the decisions log, no file missing from its index.
- **Monorepo example.** A `clone_setup` that keeps workspace packages inside the mutant clone.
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
- **Suggested code-to-document map.** Specs and code live in different repos and share no commits, so
  candidates have to come from ticket keys or pull requests. A person reviews them.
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
