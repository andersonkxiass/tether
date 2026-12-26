import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.ts";
import { loadRegistry } from "../src/registry.ts";

export const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../src/cli.ts");
const temps: string[] = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A throwaway folder with these files, removed after the tests. */
export function context(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tether-test-"));
  temps.push(root);
  write(root, files);
  return root;
}
export function write(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
export const rule = (id: string, rest: string) => `---\nid: ${id}\ntitle: ${id}\nowner: t\nstatus: active\nscope: [app]\n${rest}\n---\n`;
export const load = async (root: string) => {
  const config = loadConfig({ cwd: root });
  return { config, registry: await loadRegistry(config) };
};
