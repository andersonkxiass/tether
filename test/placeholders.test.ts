import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { check } from "../src/check.ts";
import { quotingAt } from "../src/verifiers.ts";
import { context, load, rule } from "./helpers.ts";

describe("placeholders with awkward paths", () => {
  test("quotingAt follows quotes, substitutions, escapes and comments", () => {
    const at = (command: string) => quotingAt(command, command.indexOf("@"));
    assert.equal(at("ls @"), "none");
    assert.equal(at("ls 'a' \"b\" @"), "none");
    assert.equal(at('ls "@/x"'), "double");
    assert.equal(at("ls '@/x'"), "single");
    assert.equal(at('ls "$(cat @)"'), "none");
    assert.equal(at('ls "$(cat "@")"'), "double");
    assert.equal(at('ls "$(cat x) @"'), "double");
    assert.equal(at('ls "`cat @`"'), "none");
    assert.equal(at('ls \\" @'), "none");
    assert.equal(at('ls "it\'s @"'), "double");
    assert.equal(at("ls # don't\ncat @"), "none");
    assert.equal(at("(cd x) && ls @"), "none");
  });

  const evil = `a b; echo INJECTED $(echo SUB) 'q' "d"`;
  const forms = ["cat {repo:other}/f", 'cat "{repo:other}/f"', "cat '{repo:other}/f'", 'printf %s "$(cat {repo:other}/f)"', 'printf %s "$(cat "{repo:other}/f")"', 'cat "$OTHER/f"'];
  for (const form of forms) {
    test(`a repo path is one literal word: ${form}`, async () => {
      const root = context({
        "tether.config.yaml": `repos: { app: ./app, other: ${JSON.stringify(`./${evil}`)} }\n`,
        "app/x": "",
        [`${evil}/f`]: "content",
        "rules/r.md": rule("R-1", `verifier: { kind: command, cwd: target, run: ${JSON.stringify(`${form}; exit 1`)}, env: { OTHER: "{repo:other}" } }`),
      });
      const { config, registry } = await load(root);
      const [item] = await check(config, registry.rules);
      assert.equal(item!.detail, "content");
    });
  }

  test("env values get plain paths, without shell quotes", async () => {
    const root = context({
      "tether.config.yaml": "repos: { app: ./app }\n",
      "app/x": "",
      "lib/f": "",
      "rules/r.md": rule("R-1", `verifier: { kind: command, cwd: target, run: 'test -f "$LIB/f" && test -d "$APP"', env: { LIB: "{root}/lib", APP: "{target}" } }`),
    });
    const { config, registry } = await load(root);
    assert.equal((await check(config, registry.rules))[0]!.outcome, "pass");
  });
});
