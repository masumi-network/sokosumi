import { test as base, type Page } from "@playwright/test";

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
