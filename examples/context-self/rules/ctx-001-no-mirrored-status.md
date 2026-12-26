---
id: CTX-001
title: Ticket status stays in the tracker
owner: context-maintainers
status: active
scope: [context]
verifier:
  kind: ratchet
  measure: node {root}/verifiers/mirrored-status.mjs {target}
  baseline: verifiers/mirrored-status.baseline.json
  cwd: target
  paths: [plans, memory]
fixtures:
  violating: fixtures/ctx-001/violating
  conforming: fixtures/ctx-001/conforming
---
A status copied next to a ticket key is wrong as soon as the ticket moves. Link the ticket instead.
The baseline holds the copies that were here before the rule; it only goes down.
