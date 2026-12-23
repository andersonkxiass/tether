export async function handleRefund(req: { idempotencyKey: string; chargeId: string; amountCents: number }) {
  return { refunded: req.amountCents, chargeId: req.chargeId };
}
