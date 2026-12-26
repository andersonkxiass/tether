# context-self

A context repo that checks itself: `repos: { context: . }` in the config makes it its own target.
The rules are about where content lives, not about code. Copy the ones you need and edit the
constants at the top of each verifier.

| Rule | What it stops |
|---|---|
| CTX-001 | Ticket status copied out of the tracker. A ratchet, so existing copies can shrink over time |
| CTX-002 | Shipped plans left among the active ones, or missing from the decisions log |
| CTX-003 | Files missing from the index of their folder, and index links that lead nowhere |

```sh
node ../../src/cli.ts check
node ../../src/cli.ts gaps
```

Each verifier's `paths` name the folders to read, so the fixtures' deliberate violations are never
part of a check.
