import type { Page } from "playwright";

/**
 * Taps until the page reaches `url`, up to three times. Right after sign-up a
 * tab-bar tap can land before it is live, and the tablet panel re-renders its
 * rows as it opens; either way the tap is lost, not wrong.
 */
async function tapUntil(page: Page, tap: () => Promise<void>, url: RegExp) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await tap().catch(() => {});
    const arrived = await page
      .waitForURL(url, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (arrived) return;
  }
  throw new Error(`did not reach ${url}`);
}

/**
 * Agents through the app's own navigation: the phone's You tab links it as
 * "Marketplace"; on tablet and desktop the rail's Agents section lists it.
 * A brand-new user has no rooms, and the phone's empty chat list carries no
 * Soko Bots row.
 */
export async function openAgents(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const agentsUrl = /\/agents(\?.*)?$/;
  if (name === "phone") {
    await tapUntil(
      page,
      () => nav.getByRole("link", { name: "You" }).click(),
      /\/you(\?.*)?$/,
    );
    const marketplace = page
      .getByRole("main")
      .getByRole("link", { name: "Marketplace", exact: true });
    await tapUntil(
      page,
      () => marketplace.first().click({ timeout: 10_000 }),
      agentsUrl,
    );
    return;
  }
  const section = nav.getByRole("button", { name: "Agents" });
  const agents = page.getByRole("link", { name: "Agents", exact: true });
  await tapUntil(
    page,
    async () => {
      if ((await section.getAttribute("aria-pressed")) !== "true")
        await section.click();
      await agents.first().click({ timeout: 10_000 });
    },
    agentsUrl,
  );
}
