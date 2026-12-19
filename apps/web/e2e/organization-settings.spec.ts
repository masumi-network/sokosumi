import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createSeededMailbox,
  test,
  touchBelowDesktop,
  watchConsole,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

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

/** Signs up a new Organization via the seeded mailbox so setup creates the invite link and pre-approved vendor grant. */
async function signUpWithOrganization(
  page: Page,
  baseURL: string,
  size: string,
) {
  const mailbox = await createSeededMailbox();
  await page.goto(`${baseURL}/signin`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await page.waitForURL((url) => /\/signup/.test(url.pathname));
  await page
    .getByRole("main")
    .getByRole("heading", { name: "Create your account" })
    .waitFor();
  await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("textbox", { name: "First name" }).fill("Ada");
  await page.getByRole("textbox", { name: "Last name" }).fill(size);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();
  await page.waitForURL((url) => /\/setup$/.test(url.pathname));
  await page.getByRole("radio", { name: /Organization/ }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  const dialog = page.getByRole("dialog", { name: "Create organization" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Ada Test Studio");
  await dialog.getByRole("textbox", { name: "Website" }).fill("example.com");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("heading", { name: "Your logo" }).waitFor();
  await dialog
    .getByRole("button", { name: /^(Skip for now|Continue)$/ })
    .click();
  await dialog.getByRole("button", { name: "Finish setup" }).click();
  await dialog.getByRole("button", { name: "Go to workspace" }).click();
  await page.waitForURL((url) => /\/setup\/assistant$/.test(url.pathname));
  await page.getByRole("link", { name: "Later" }).click();
  await page.waitForURL((url) => /^(\/|\/chat)$/.test(url.pathname));
}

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
  test.setTimeout(120_000);
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);
  // Avoid external Google favicon redirect -> 404 for the synthetic example.com organization website.
  await page.route(
    /https:\/\/(www\.google\.com\/s2\/favicons|t\d+\.gstatic\.com\/faviconV2)/,
    (route) => route.fulfill({ status: 204, body: "" }),
  );

  await signUpWithOrganization(page, baseURL!, size);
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
  // Wait for streaming SSR to settle so a hidden template copy is not matched alongside the live card.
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
  expect(errors).toEqual([]);
});
