export function total(amountsCents: number[]): number {
  return amountsCents.reduce((sum, a) => sum + a, 0);
}
