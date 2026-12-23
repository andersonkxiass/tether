---
id: PAY-005
title: Every handler takes an idempotency key
owner: team-payments
status: active
scope: [backend-payments]
verifier:
  kind: command
  run: node verifiers/idempotency-key.mjs {target}
  paths: src/payments/handlers
---
Retries from the gateway must not charge twice.
