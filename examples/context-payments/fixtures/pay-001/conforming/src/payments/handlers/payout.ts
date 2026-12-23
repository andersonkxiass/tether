import { audit } from "../audit.ts";
export async function handlePayout(req: { amountCents: number }) {
  audit("payout", { amount: req.amountCents });
  return { paid: req.amountCents };
}
