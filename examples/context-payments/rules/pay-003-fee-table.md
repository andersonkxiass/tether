---
id: PAY-003
title: Fees follow the fee table in models/fee-table.json
owner: team-payments
status: active
review_by: 2027-03-31
scope: [backend-payments]
verifier:
  kind: command
  run: node verifiers/fee-table-oracle.mjs {target}
  paths: src/payments/fees.ts
fixtures:
  violating:
    - fixtures/pay-003/violating-card-boundary
    - fixtures/pay-003/violating-boleto-rate
  conforming: fixtures/pay-003/conforming
expect:                   # flagged for the right reason: the boundary, and the rate
  fixtures/pay-003/violating-card-boundary: "card 9999: expected 399, got 299"
  fixtures/pay-003/violating-boleto-rate: "boleto 0: expected 349, got 350"
---
The fee table is the business decision; the code must match it. To change a fee, change the
table and the code in the same piece of work: the oracle fails until both agree.
