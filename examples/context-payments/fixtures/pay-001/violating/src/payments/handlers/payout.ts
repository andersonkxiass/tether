export async function handlePayout(req: { amountCents: number }) {
  return { paid: req.amountCents };
}
