export function total(amounts: string[]): string {
  return amounts.reduce((sum, a) => sum + parseFloat(a), 0).toFixed(2);
}
