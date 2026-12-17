import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const e2e = join(import.meta.dirname, "../../../apps/web/e2e");
const exactRoot = /\.waitForURL\s*\(\s*`\$\{\s*\w+\s*\}\/`/;
const nodeTest = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']node:test["']/;

test("Web E2E uses Vitest and accepts the chat redirect after setup", () => {
  for (const file of globSync("**/*.ts", { cwd: e2e })) {
    const source = readFileSync(join(e2e, file), "utf8");
    expect(source, file).not.toMatch(nodeTest);
    expect(source, file).not.toMatch(exactRoot);
  }
});

test("rejects regressions in runner imports and setup waits", () => {
  expect('import { test } from "node:test";').toMatch(nodeTest);
  expect("await other.waitForURL(`${BASE_URL}/`);").toMatch(exactRoot);
  expect("await page.waitForURL(`${BASE_URL}/chat`);").not.toMatch(exactRoot);
});
