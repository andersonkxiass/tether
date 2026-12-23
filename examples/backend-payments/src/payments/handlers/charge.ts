import { audit } from "../audit.ts";
import { computeFee, type Method } from "../fees.ts";

export async function handleCharge(req: { idempotencyKey: string; method: Method; amountCents: number }) {
  const fee = computeFee(req.method, req.amountCents);
  audit("charge", { key: req.idempotencyKey, amount: req.amountCents, fee });
  return { charged: req.amountCents + fee };
}
