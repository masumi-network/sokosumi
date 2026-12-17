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
    const errors: string[] = [];
    page.on("response", (response) => {
      if (response.status() >= 500) {
        const path = new URL(response.url()).pathname;
        // The nightly stack has no live Ably credentials.
        if (path === "/api/ably/auth" && response.status() === 502) return;
        errors.push(`HTTP ${response.status()} ${path}`);
      }
    });
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      const url = message.location().url;
      // Local Next lacks Vercel analytics and disposable users lack avatars.
      if (
        text.startsWith(
          "Failed to load resource: the server responded with a status of 404",
        ) &&
        (/\/_vercel\/(speed-)?insights\/script\.js$/.test(url) ||
          url.startsWith("https://gravatar.com/avatar/"))
      )
        return;
      if (
        text.startsWith("Refused to execute script from") &&
        /\/_vercel\/(speed-)?insights\/script\.js'/.test(text)
      )
        return;
      if (
        url.startsWith(`${baseURL}/api/ably/auth?`) &&
        text.startsWith(
          "Failed to load resource: the server responded with a status of 502",
        )
      )
        return;
      if (
        text.startsWith(
          "Ably auth request failed {error: AblyBrowserAuthError: Ably auth failed (502):",
        )
      )
        return;
      errors.push(text);
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});

export async function openDocument(page: Page, path: string) {
  if (page.url() !== "about:blank") {
    await checkPageErrors(page);
    await page.clearPageErrors();
  }
  const response = await page.goto(path);
  expect(response?.ok(), `${path} status ${response?.status()}`).toBe(true);
}

export async function checkPageErrors(page: Page) {
  const info = test.info();
  const errors = await page.pageErrors();
  // Remove this exception once the compact layout hydrates cleanly.
  // Each page.goto hydrates a new document. Client-side transitions do not.
  if (info.project.name === "phone" || info.project.name === "tablet") {
    expect(errors.map((error) => error.message)).toEqual([
      expect.stringMatching(/^Minified React error #418;/),
    ]);
    info.annotations.push({
      type: "hydration",
      description: new URL(page.url()).pathname,
    });
  } else {
    expect(errors).toEqual([]);
  }
}
