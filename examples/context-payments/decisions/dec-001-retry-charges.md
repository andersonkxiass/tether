---
id: DEC-001
title: Retry failed card charges every night, up to 3 times
owner: team-payments
status: accepted
decided: 2027-01-15
assumptions:
  - id: recovery-rate
    claim: Retrying recovers at least one failed charge in five
    measure: node measures/recovery-rate.mjs {target}
    data: data/charge-retries
    needs: { retried_charges: { min: 200 } }
    holds: { recovered_pct: { min: 20 } }
    judge_from: 2027-03-01
    review_by: 2027-06-30
    fixtures:
      broken: fixtures/dec-001/recovery-rate/broken      # 19.9%: just under
      holding: fixtures/dec-001/recovery-rate/holding    # exactly 20%
  - id: customers-accept-retries
    claim: Customers prefer a retry to an email asking for a new card
    how: Ask support for complaints about repeated charges
    review_by: 2027-04-30
---
Most failed charges are for lack of funds, and many of those customers have money a day or two later. A
retry costs us a fee and may annoy the customer.

We also considered an email with a link to pay with another card. If the recovery rate does not hold, that
is what we would do instead.
