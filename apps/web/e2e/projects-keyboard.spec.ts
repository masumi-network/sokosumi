import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
  withoutAblyAuthErrors,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A keyboard user's Project: the wizard announces how the brand went, every
// project page has its own title, and following a project tab, going Back
// or closing Edit leaves focus on the current tab instead of the page body.
const PROJECT = "E2E keyboard launch";

test.use(touchBelowDesktop);

test("project pages keep keyboard focus and name themselves", async ({
  signedInPage: page,
}) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);

  // The wizard by keyboard: type, Tab, Enter.
  await page.goto("/projects");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("heading", { name: "No projects yet" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^(New project|Create project)$/ })
    .filter({ visible: true })
    .click();
  const wizard = page.getByRole("dialog", { name: "New project" });
  await wizard.getByLabel("Project name").fill(PROJECT);
  await page.keyboard.press("Tab");
  await page.keyboard.type("example.com");
  await wizard.getByRole("button", { name: "Continue" }).focus();
  await page.keyboard.press("Enter");
  await wizard.getByRole("button", { name: "Continue" }).focus();
  await page.keyboard.press("Enter");
  await wizard.getByRole("button", { name: "Create project" }).focus();
  await page.keyboard.press("Enter");

  // Focus moves to Open project at once, so the brand line is a live
  // region and its result is read out when it changes.
  const status = wizard.getByRole("status");
  // Brand generation fetches example.com and may take longer or fail without an LLM key.
  await expect(
    status.filter({ hasText: /Brand is ready|couldn't finish/ }),
  ).toBeVisible({ timeout: 120_000 });
  await wizard.getByRole("button", { name: "Open project" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/projects\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();
  const overviewUrl = page.url();
  const overviewTab = page.getByRole("link", { name: "Overview" });
  await expect(overviewTab).toBeFocused();
  await expect(page).toHaveTitle(new RegExp(`${RegExp.escape(PROJECT)}$`));

  // Following a tab with Enter keeps focus on the new current tab, and
  // the page's title names the section and the project.
  await page.keyboard.press("Tab");
  const designTab = page.getByRole("link", { name: "Design" });
  await expect(designTab).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/design-md$/);
  await expect(designTab).toBeFocused();
  await expect(page).toHaveTitle(
    new RegExp(`Design · ${RegExp.escape(PROJECT)}$`),
  );

  // Back shows the Overview Next kept: focus comes back to its tab.
  await page.goBack();
  await expect(page).toHaveURL(overviewUrl);
  await expect(overviewTab).toBeFocused();
  await expect(page).toHaveTitle(
    new RegExp(`^[^·]*${RegExp.escape(PROJECT)}$`),
  );

  // Closing Edit with Escape returns to the current tab, not the body.
  await page
    .getByRole("button", { name: "More actions" })
    .filter({ visible: true })
    .click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(
    page.getByRole("dialog", { name: "Edit project" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(overviewUrl);
  await expect(overviewTab).toBeFocused();

  // A fresh load leaves focus where the browser puts it.
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return !active || active === document.body
          ? "body"
          : (active.textContent ?? "").trim();
      }),
    )
    .toBe("body");

  await expectNoSidewaysScroll(page);
  expect(withoutAblyAuthErrors(errors)).toEqual([]);
});
