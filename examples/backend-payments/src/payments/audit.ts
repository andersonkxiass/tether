export function audit(action: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ action, ...data }));
}
