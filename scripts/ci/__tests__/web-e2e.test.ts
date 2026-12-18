import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const web = join(import.meta.dirname, "../../../apps/web");
const e2e = join(web, "e2e");
const nodeTest = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']node:test["']/;
const root = /^(?:`\$\{\s*\w+\s*\}\/`|\w+\s*\+\s*["'`]\/["'`])$/;

function waitsForRoot(source: string) {
  const names = new Set<string>();
  for (const [, name, value] of source.matchAll(
    /\bconst\s+(\w+)\s*=\s*([^;\n]+)/g,
  )) {
    if (root.test(value.trim())) names.add(name);
  }
  for (const [, argument] of source.matchAll(/\.waitForURL\s*\(\s*([^,)]+)/g)) {
    const value = argument.trim();
    if (root.test(value) || names.has(value)) return true;
  }
  return false;
}

test("Web E2E uses Vitest and accepts the chat redirect after setup", () => {
  for (const file of globSync("**/*.ts", { cwd: e2e })) {
    const source = readFileSync(join(e2e, file), "utf8");
    expect(source, file).not.toMatch(nodeTest);
    expect(waitsForRoot(source), file).toBe(false);
  }
});

// A sleep or a forced click turns a real failure into a pass: wait on a condition.
const masked = /\.waitForTimeout\s*\(|\bforce\s*:\s*true\b/;

test("browser tests wait on conditions, not sleeps or forced clicks", () => {
  const files = [
    // The Vitest journeys (e2e/*.test.ts) keep their sleeps until ported.
    ...globSync("e2e/**/*.spec.ts", { cwd: web }),
    ...globSync("src/**/*.browser.test.{ts,tsx}", { cwd: web }),
  ];
  expect(files.some((file) => file.includes(".browser.test."))).toBe(true);
  expect(files.some((file) => file.endsWith(".spec.ts"))).toBe(true);
  for (const file of files) {
    expect(readFileSync(join(web, file), "utf8"), file).not.toMatch(masked);
  }
  expect("await page.waitForTimeout(500);").toMatch(masked);
  expect("await button.click({ force: true });").toMatch(masked);
  expect("await expect.poll(() => box.width).toBe(40);").not.toMatch(masked);
});

test("rejects regressions in runner imports and setup waits", () => {
  expect('import { test } from "node:test";').toMatch(nodeTest);
  expect(waitsForRoot("await other.waitForURL(`${BASE_URL}/`);")).toBe(true);
  expect(waitsForRoot('await page.waitForURL(BASE + "/");')).toBe(true);
  expect(
    waitsForRoot("const url = `${baseUrl}/`; await page.waitForURL(url);"),
  ).toBe(true);
  expect(
    waitsForRoot(
      'const url = BASE + "/"; await page.waitForURL(url, options);',
    ),
  ).toBe(true);
  expect(waitsForRoot("await page.waitForURL(`${BASE_URL}/chat`);")).toBe(
    false,
  );
  expect(waitsForRoot('const url = BASE + "/"; await page.goto(url);')).toBe(
    false,
  );
});

test("nightly generates the Prisma client before baseline imports on a clean install", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "../../../.github/workflows/web-e2e.yml"),
    "utf8",
  );
  const generate = workflow.indexOf(
    "pnpm exec turbo run prisma:generate --filter=@sokosumi/database",
  );
  expect(generate).toBeGreaterThanOrEqual(0);
  expect(workflow.indexOf("prisma:apply-baselines")).toBeGreaterThan(generate);
});
