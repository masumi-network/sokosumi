import { test as base, expect, type Page } from "@playwright/test";

export const test = base.extend<{ signedInPage: Page }>({
  signedInPage: async ({ page, baseURL }, use) => {
    const core = new URL(process.env.CORE_APP_BASE_URL ?? "");
    if (
      !baseURL ||
      !["localhost", "127.0.0.1"].includes(core.hostname) ||
      core.hostname !== new URL(baseURL).hostname
    ) {
      throw new Error(
        "Seeded sign-in requires Web and Core on the same local host",
      );
    }
    // Load the Node seed at runtime so Web's ES2017 compiler skips database sources.
    const seedModule = "../../../scripts/agent-db/seed-auth-fixtures.mjs";
    const { seedPlaywrightUser } = await import(seedModule);
    const response = await page.request.post(
      new URL("/auth/sign-in/email", core).href,
      {
        data: await seedPlaywrightUser(),
        headers: { Origin: baseURL },
        maxRedirects: 0,
      },
    );
    if (!response.ok())
      throw new Error(`Seeded sign-in failed (HTTP ${response.status()})`);
    await use(page);
  },
});

// Compact layouts currently report React #418 once per full document load.
export async function checkPageErrors(page: Page, documentLoads: number) {
  const info = test.info();
  const errors = await page.pageErrors();
  const hydration = errors.filter((error) =>
    error.message.startsWith("Minified React error #418;"),
  );
  for (const error of hydration) {
    info.annotations.push({ type: "hydration", description: error.message });
  }
  expect(errors).toEqual(hydration);
  expect(hydration.length).toBeLessThanOrEqual(
    info.project.name === "desktop" ? 0 : documentLoads,
  );
}
