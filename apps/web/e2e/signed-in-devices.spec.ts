import { expect } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  signIn,
  test,
  touchBelowDesktop,
  watchConsole,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user signed in twice (two isolated browser contexts) sees both devices
// under Account > Signed-in devices, signs the other one out from the first,
// and the list drops it. On desktop the signed-out context is then reloaded
// until it lands on sign-in: Core's cookie cache lets it pass for up to five
// minutes (ADR 0069), so that check waits up to seven.

test.use(touchBelowDesktop);

test("a user signs out their other device", async ({
  browser,
  baseURL,
  viewport,
  isMobile,
  hasTouch,
  seeded,
  signedInPage: page,
}) => {
  coreUrl(baseURL);
  const second = await browser.newContext({
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  });
  try {
    const other = await second.newPage();
    await signIn(other, baseURL!, seeded.owner);
    const otherConsoleErrors = watchConsole(other, baseURL!);
    const errors = collectPageErrors(page);
    const otherErrors = collectPageErrors(other);

    await page.goto("/account");
    await rejectNonEssentialCookies(page);
    const card = page.locator('[data-slot="card"]').filter({
      has: page.getByRole("heading", { name: "Signed-in devices" }),
    });
    const rows = card.getByRole("listitem");
    await expect(rows, "both devices listed").toHaveCount(2);
    await expect(rows.first().getByText("This device")).toBeVisible();
    await card.scrollIntoViewIfNeeded();

    // Only the other device's row: "Sign out all other devices" also
    // starts with "Sign out".
    await rows
      .nth(1)
      .getByRole("button", { name: /^Sign out / })
      .click();
    await expect(page.getByText("Device signed out.")).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(
      card.getByRole("button", { name: "Sign out all other devices" }),
      "bulk sign-out still offered with one device",
    ).toHaveCount(0);

    if (test.info().project.name === "desktop") {
      // Core's cookie cache lets a revoked session pass for up to five minutes (ADR 0069).
      test.setTimeout(8 * 60_000);
      await expect
        .poll(
          async () => {
            await other.goto("/account");
            return new URL(other.url()).pathname;
          },
          {
            message: "signed-out device still opens Account",
            // Core's cookie cache expires in five minutes (ADR 0069); allow up to seven.
            timeout: 7 * 60_000,
            intervals: [20_000],
          },
        )
        .toBe("/signin");
    }

    await expectNoSidewaysScroll(page);
    expect(errors).toEqual([]);
    expect(otherErrors).toEqual([]);
    expect(
      otherConsoleErrors.filter(
        (entry) =>
          !(
            entry.startsWith("Refused to execute script from") &&
            /\/signin\?returnUrl=%2F_vercel%2F(speed-)?insights%2Fscript\.js'/.test(
              entry,
            )
          ),
      ),
    ).toEqual([]);
  } finally {
    await second.close();
  }
});
