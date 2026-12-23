export type Method = "pix" | "card" | "boleto";

/** Fee in cents for a payment of `amountCents`. */
export function computeFee(method: Method, amountCents: number): number {
  switch (method) {
    case "pix":
      return 0;
    case "card":
      return Math.round((amountCents * (amountCents <= 9_999 ? 399 : 299)) / 10_000);
    case "boleto":
      return 350;
  }
}
