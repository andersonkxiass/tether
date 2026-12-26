---
id: PAY-001
title: Every payment handler records an audit entry
owner: team-payments
status: active
review_by: 2027-06-30
scope: [backend-payments]
verifier:
  kind: command
  run: node verifiers/handlers-audit.mjs {target}
  paths: src/payments/handlers
fixtures:
  violating: fixtures/pay-001/violating
  conforming: fixtures/pay-001/conforming
expect:
  fixtures/pay-001/violating: "handler without audit(): payout.ts"
---
Finance reconciles from the audit log. A handler that moves money without `audit()` creates a
gap that only shows up at month end.
