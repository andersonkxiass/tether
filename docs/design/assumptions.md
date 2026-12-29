# Design: assumptions behind a decision

Status: steps 1 and 2 are built (schema, `lint`, `tether assumptions`, `guard`). `report` and docket are not.

## The problem

A rule says what the code must do. A decision says why it does that, and it rests on facts that can stop
being true: how many customers do something, how much data there is, what a supplier charges. Nobody
checks those again. The code keeps following the decision, every rule passes, and the reason is gone.

| | A rule | An assumption |
|---|---|---|
| Is about | the code | the world the code runs in |
| Changes when | someone commits | time passes |
| When it fails | fix the code | think about the decision again |
| May block a commit | yes | no: the author did not cause it |

The last two rows are why this is not another rule kind. `check` runs in hooks and on pull requests, and
docket's tickets for it say "fix the code".

## A decision

A Markdown file with frontmatter, named by the `decisions` globs in the config. There is no default, so a
team's existing decision records are left alone until it opts in. Other frontmatter fields are the team's
own. The numbers here are invented.

```markdown
---
id: DEC-001
title: Retry failed card charges every night, up to 3 times
owner: team-payments
status: accepted              # draft | accepted | superseded
decided: 2026-12-15
assumptions:
  - id: recovery-rate
    claim: Retrying recovers at least one failed charge in five
    measure: node measures/recovery-rate.mjs {target}
    data: data/charge-retries          # {target} in a normal run
    needs: { retried_charges: { min: 200 } }
    holds: { recovered_pct: { min: 20 } }
    judge_from: 2027-03-01
    review_by: 2027-06-30
    fixtures:
      broken: fixtures/dec-001/recovery-rate/broken
      holding: fixtures/dec-001/recovery-rate/holding
  - id: customers-accept-retries
    claim: Customers prefer a retry to an email asking for a new card
    how: Ask support for complaints about repeated charges
    review_by: 2027-04-30
---
Why we decided this, what else we considered, and what we would do instead.
```

- `measure` prints a JSON object of non-negative numbers, as a ratchet's `measure` does.
- `holds` is the threshold. It is in the document, not in the script, so a reviewer sees it and `guard`
  can tell when it gets looser. Each number takes `min`, `max` or both.
- `needs` says how much data a verdict takes.
- `judge_from` gives a new decision time to produce data.
- `review_by` is required. It is the only protection an assumption has when it cannot be measured, or
  when its data never arrives.
- An assumption with `how` and no `measure` is for people. Product judgement belongs there: a number
  that only looks like evidence is worse than a date to talk about it.

## The command

`tether assumptions` runs every assumption of every accepted decision, and first runs each `measure` on
its fixtures.

| Outcome | Meaning | Exit |
|---|---|---|
| `holds` | enough data, and the threshold is met | 0 |
| `broken` | enough data, and it is not met: reopen the decision | 1 |
| `overdue` | `review_by` has passed, whatever the numbers say | 1 |
| `unproven` | the measure got a fixture wrong, so its verdict counts for nothing | 1 |
| `early` | before `judge_from`: the data is not measured | 0 |
| `not-enough-data` | `needs` is not met | 0 |
| `manual` | for people, and not overdue | 0 |
| `unavailable`, `error` | could not measure | 3 |

When several apply, the first of these wins: `unproven`, `broken`, `overdue`, `early`, `unavailable` or
`error`, `not-enough-data`, `holds`. A late review never hides a broken assumption. Before `judge_from` only
the fixtures run, because the data may not exist yet. A number that `needs` or `holds` names and the measure does
not print is an `error`. It is never read as 0.

`not-enough-data` exits 0 and is always listed. It cannot hide for long, because `review_by` turns it into
`overdue`. If the decision depends on the data arriving, make that the assumption: put the count in
`holds`, with a `judge_from`.

It is a separate command, so `check`, its exit codes and its `--json` do not change, and existing hooks
cannot start blocking on an assumption. Run it on a schedule, once a day or once a week, not on pull
requests.

## Private numbers stay private

Rules read code. Assumptions read production data, and CI logs and tickets are often seen by more people
than the data is.

- **Values are hidden by default.** Text and `--json` output give the id, the outcome, the owner, the file and
  the names of the numbers that failed, never the claim, what was measured or what the script printed.
  `--show-values` adds those, for a terminal.
- **Errors too.** A failed query can print rows or a connection string. By default tether reports the exit
  code and says to use `--show-values`.
- **Tickets carry no text from the decision.** docket writes the id, the outcome, the owner and the path of
  the file. The title and the claim stay in the context repo.
- **Only totals in `data`.** Export counts and percentages, not customer rows, and keep the folder out of
  git.
- **Fixtures are invented.** They are committed, so never copy them from production.
- tether sends nothing anywhere. The context repo holds the decisions, so its access rules decide who can
  read them.

This cannot stop a `measure` from sending data somewhere itself. Review it like any script that can read
production.

## Where the data comes from

A scheduled job with read-only access exports totals to the `data` folder, and `measure` reads the folder.
A fixture is a folder of the same shape, so the fixtures run the same code as production does, and tether
needs no database password.

The fixtures do not prove the export: a wrong query there gives a confident wrong answer. Keep it small
and put the arithmetic in `measure`. The export should also write its date, and `available_if` should fail
when that is too old, or last month's file would pass forever. tether runs `available_if` for the data and
not for fixtures, whose dates are always old.

## When an assumption breaks

A person does one of these, in a pull request to the context repo:

1. **Replace the decision.** Set `status: superseded` and `replaced_by: DEC-007`. Its assumptions stop
   running.
2. **Keep it for a new reason.** Change the threshold or the claim, and say why in the document. `guard`
   reports the looser threshold, so a reviewer has to agree to it.

There is no "ignore" switch.

## What else changes

- **`lint`**: ids are unique; owners exist; `replaced_by` names a decision; `measure` uses `{target}` and
  comes with `data`, `holds` and `review_by`; a measured assumption without a `broken` fixture is a
  warning, or an error with `--strict`; an accepted decision with no assumptions is a warning. An overdue
  assumption is reported by `assumptions`, not by `lint`, which runs on pull requests.
- **`guard`**: reports a decision or assumption that was removed, a decision that went back to draft or was
  superseded with nothing in force in its place (no replacement, a draft, or one with no assumptions), a
  looser `holds`, any change to `needs`, a later `judge_from` or `review_by`, a changed `measure`, `data`
  or `how`, and any change to the fixtures or to the files the measure is made of. `needs` counts both
  ways: more data puts the verdict off, less gives one on thin evidence. It names the number, not the
  bound, which can be private. A claim is prose and is not reported.
- **`report`**: a "Decisions" table with id, assumption, outcome, owner and review date.
- **docket**: reads `tether assumptions --json` and opens `<context>:DEC-001/recovery-rate` for `broken` and
  `overdue`. It closes the ticket on `holds`, on `manual` after a new review date, or when the decision is
  superseded. Any other outcome proves nothing and leaves the ticket alone.
- **Not changed**: `check`, `gaps`, `coverage` and `index`. Assumptions do not count as rules, and agents do
  not load them.

## Finding the assumptions

tether does not find them, and no model takes part in a verdict. An ordinary review by a fresh agent can
propose them:

> Review this decision. For each objection, name the measurement that would prove it right or wrong, with
> a threshold and the date by which we could know. If only a person can judge it, say so.

A person picks the few that would change the decision. One or two is normal; ten is a sign that nobody
will look at them.

## Order of work

1. Schema, `lint` and `tether assumptions`, with DEC-001 in `examples/context-payments`.
2. `guard`, so that a threshold cannot be loosened without a person being told.
3. docket tickets, then `report`.

Stop after step 2 if real use shows no assumption that changed what someone did.

## Open questions

- **Should `broken` need two runs in a row?** It would stop tickets that open and close around the
  threshold, but tether keeps no history. Proposed: no, ask for a longer window in `measure`.
- **Should a decision name the rules that enforce it?** Then a broken assumption could list the rules to
  look at again. Proposed: later, once someone needs it.
