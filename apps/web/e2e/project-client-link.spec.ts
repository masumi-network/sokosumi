import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new owner creates a Project, makes its client progress link from the
 * Project menu, opens it signed out in a separate browser context (Project
 * name, nothing to show yet, never indexed), stops sharing, and the same link
 * answers 404. Free only: a Project and a share link.
 */
const PROJECT = "E2E client progress";

test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

test("a Project's client link shows progress signed out and stops", async ({
  browser,
  baseURL,
  viewport,
  isMobile,
  hasTouch,
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/projects");
  await rejectNonEssentialCookies(page);
  await page
    .getByRole("button", { name: /^(New project|Create project)$/ })
    .filter({ visible: true })
    .click();
  const wizard = page.getByRole("dialog", { name: "New project" });
  await wizard.getByLabel("Project name").fill(PROJECT);
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Create project" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();

  const openShare = async () => {
    // Both compact and desktop layouts render a More actions button.
    await page
      .getByRole("button", { name: "More actions" })
      .filter({ visible: true })
      .click();
    await page.getByRole("menuitem", { name: "Share with client" }).click();
    return page.getByRole("dialog", {
      name: "Share progress with a client",
    });
  };
  const dialog = await openShare();
  // The client's view is explained before any link exists.
  await expect(
    dialog.getByText("They never see briefs, results, files", { exact: false }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Create link" }).click();
  const linkField = dialog.getByRole("textbox", { name: "Client link" });
  await expect(linkField).toBeVisible();
  const link = await linkField.inputValue();
  expect(link).toMatch(/\/share\/[0-9a-f-]{36}$/);
  await expectNoSidewaysScroll(page);

  const client = await browser.newContext({
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  });
  try {
    const clientPage = await client.newPage();
    const clientErrors = collectPageErrors(clientPage);
    await clientPage.goto(link);
    await expect(
      clientPage.getByRole("heading", { level: 1, name: PROJECT }),
    ).toBeVisible();
    await expect(clientPage.getByText("No tasks to show yet.")).toBeVisible();
    await expect(clientPage.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, nofollow",
    );
    await expect(clientPage).toHaveTitle("Sokosumi - Project progress");
    await expectNoSidewaysScroll(clientPage);

    await dialog.getByRole("button", { name: "Stop sharing" }).click();
    await expect(
      page.getByText("Sharing stopped. The link no longer works."),
    ).toBeVisible();
    // The route streams, so Next answers 200 and renders the not-found page.
    await clientPage.reload();
    await expect(
      clientPage.getByText("The page you're looking for doesn't exist"),
    ).toBeVisible();
    await expect(
      clientPage.getByRole("heading", { name: PROJECT }),
    ).toHaveCount(0);

    expect(clientErrors).toEqual([]);
  } finally {
    await client.close();
  }

  expect(errors).toEqual([]);
});
