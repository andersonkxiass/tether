---
id: PAY-002
title: Money is integer cents, never floats
owner: team-payments
status: active
review_by: 2027-06-30
scope: [backend-payments]
verifier:
  kind: semgrep
  config: verifiers/pay-002.semgrep.yml
  paths: src/payments
fixtures:
  violating: fixtures/pay-002/violating
  conforming: fixtures/pay-002/conforming
---
Floating point loses cents on sums and rounding. Amounts travel as integer cents end to end.
