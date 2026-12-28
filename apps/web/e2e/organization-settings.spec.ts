import { expect, type Locator } from "@playwright/test";

import {
  collectPageErrors,
  signUpWithSeededOrganization,
  test,
  touchBelowDesktop,
  watchConsole,
  withoutAblyAuthErrors,
} from "./fixtures.ts";

/**
 * A new owner opens Settings: the daily stand-up asks for its time with a
 * time field and its zone from a list that includes UTC, and saving UTC
 * survives a reload. The setup's invite link keeps Copy link and Revoke on
 * screen at every size. Vendor access says Sokosumi added the pre-approved
 * vendor when the workspace was created, and the grant form waits for an
 * explicit vendor. Free only: the stand-up stays off, nothing is sent, and
 * no vendor is ever granted.
 */
test.use(touchBelowDesktop);

async function expectInside(locator: Locator, width: number, label: string) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${label} is on screen`).not.toBeNull();
  expect(box!.x, `${label} starts at ${box!.x}`).toBeGreaterThanOrEqual(0);
  expect(
    box!.x + box!.width,
    `${label} ends at ${box!.x + box!.width} on a ${width}px screen`,
  ).toBeLessThanOrEqual(width);
}

test("stand-up saves UTC from the list; invite link actions fit; vendor grant waits for a pick", async ({
  page,
  baseURL,
  viewport,
}, testInfo) => {
  // Signs up through the real setup wizard before checking Settings and Team.
  test.setTimeout(120_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);
  // Avoid external Google favicon redirect -> 404 for the synthetic example.com organization website.
  await page.route(
    /https:\/\/(www\.google\.com\/s2\/favicons|t\d+\.gstatic\.com\/faviconV2)/,
    (route) => route.fulfill({ status: 204, body: "" }),
  );

  await signUpWithSeededOrganization(page, baseURL!, size);
  // Attach after sign-in, matching signedInPage (unauthenticated middleware redirects /_vercel/* to /signin?returnUrl=...).
  const consoleErrors = watchConsole(page, baseURL!);
  await page.goto("/organization");

  const time = page.getByLabel("Time", { exact: true });
  await expect(time).toBeVisible();
  await expect(time).toHaveAttribute("type", "time");

  const zone = page.getByRole("combobox", { name: "Time zone" });
  await zone.click();
  await page.getByRole("option", { name: "UTC", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Stand-up settings saved.")).toBeVisible();

  await page.reload();
  await expect(
    page
      .getByRole("combobox", { name: "Time zone" })
      .filter({ hasText: "UTC" }),
  ).toBeVisible();

  // Invite links live on Company › Team.
  await page.goto("/company/team");
  const row = page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: "Revoke" }) })
    .first();
  await expectInside(
    row.getByRole("button", { name: "Copy link" }),
    viewport!.width,
    "Copy link",
  );
  await expectInside(
    row.getByRole("button", { name: "Revoke" }),
    viewport!.width,
    "Revoke",
  );

  await page.goto("/organization");
  await expect(
    page.getByRole("main").getByRole("heading", { name: "Ada Test Studio" }),
  ).toBeVisible();
  // Wait for React streaming SSR to finish swapping its hidden div#S:*[hidden] segments (two matched before hydration).
  await expect(
    page.getByText("Added by Sokosumi when this workspace was created", {
      exact: false,
    }),
  ).toBeVisible();
  const vendors = page.locator("#vendor-workspace-access");
  await vendors.scrollIntoViewIfNeeded();
  await expect(
    vendors.getByText("Added by Sokosumi when this workspace was created", {
      exact: false,
    }),
  ).toBeVisible();
  const vendor = vendors.getByRole("combobox", { name: "Vendor" });
  await expect(vendor).toContainText(/Choose a vendor/);
  const grant = vendors.getByRole("button", {
    name: "Grant access",
    exact: true,
  });
  await expect(grant).toBeDisabled();
  await vendor.click();
  // Vendors with a grant already are listed but disabled; pick any other.
  await page
    .getByRole("listbox")
    .getByRole("option", { disabled: false })
    .first()
    .click();
  await expect(grant).toBeEnabled();
  // Never submit: that would grant a real vendor access.

  expect(consoleErrors).toEqual([]);
  // No Ably here, and this journey reloads.
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});
