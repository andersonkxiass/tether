---
covers:
  backend-payments: src/payments/**
---
# Payments

Handlers charge and refund. Each one takes an idempotency key, because the provider retries, and
writes an audit entry. Fees come from the table in `models/fee-table.json`.
