---
id: CTX-002
title: Shipped plans are archived and listed in the decisions log
owner: context-maintainers
status: active
scope: [context]
verifier:
  kind: command
  run: node verifiers/shipped-plans.mjs {target}
  paths: [plans, decisions.md]
fixtures:
  violating:
    - fixtures/ctx-002/violating-not-archived
    - fixtures/ctx-002/violating-not-logged
  conforming: fixtures/ctx-002/conforming
---
A plan that shipped is history. Left among the active plans, agents read it as work to do.
