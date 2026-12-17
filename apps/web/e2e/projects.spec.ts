import { expect } from "@playwright/test";

import { checkPageErrors, openDocument, test } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

const PROJECT = "E2E bakery launch";

test("create a project, reject an empty DESIGN.md, hide, show and close it", async ({
  signedInPage: page,
}) => {
  test.setTimeout(60_000);
  await openDocument(page, "/projects");
  await rejectNonEssentialCookies(page);
  await page.getByRole("heading", { name: "No projects yet" }).waitFor();
  await page
    .getByRole("button", { name: /^(New project|Create project)$/ })
    .filter({ visible: true })
    .first()
    .press("Enter");
  const wizard = page.getByRole("dialog", { name: "New project" });
  await wizard.getByLabel("Project name").fill(PROJECT);
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/\/projects\/[^/?]+$/);
  await page.getByRole("heading", { level: 1, name: PROJECT }).waitFor();

  await page.getByRole("button", { name: "Upload" }).click();
  // The nightly stack has no Blob store. Empty files are rejected locally.
  await page.locator('input[type="file"]').setInputFiles({
    name: "DESIGN.md",
    mimeType: "text/markdown",
    buffer: Buffer.alloc(0),
  });
  await expect(
    page
      .getByText("This file is empty. Choose a DESIGN.md with content.")
      .first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "More actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Close" }).press("Enter");
  const confirm = page.getByRole("alertdialog", { name: "Close project?" });
  await confirm.waitFor();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await confirm.getByRole("button", { name: "Keep project open" }).click();
  await confirm.waitFor({ state: "detached" });
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Hidden, the project leaves Open; a filter in Open points to Hidden and
  // opens it with the filter kept.
  await openDocument(page, "/projects");
  const card = page.getByRole("article").filter({ hasText: PROJECT });
  await card.getByRole("button", { name: "More actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Hide" }).press("Enter");
  await card.waitFor({ state: "detached" });
  await page.getByLabel("Filter projects").fill("bakery");
  await page
    .getByRole("heading", { name: 'No open projects match "bakery".' })
    .waitFor();
  await page.getByRole("link", { name: "Show hidden projects" }).click();
  await page.waitForURL(/\/projects\?state=hidden&q=bakery$/);
  await card.waitFor();
  await expect(page.getByLabel("Filter projects")).toHaveValue("bakery");

  // Shown again and closed, the card stays in Open marked Closing until
  // the close finishes, saying what is left.
  await card.getByRole("button", { name: "More actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Show" }).press("Enter");
  await card.waitFor({ state: "detached" });
  // In the app, not a reload: a reload would cancel the Show in flight.
  await page.getByRole("radio", { name: "Open" }).click();
  await page.getByRole("button", { name: "Clear filter" }).click();
  await card.getByRole("button", { name: "More actions" }).press("Enter");
  await page.getByRole("menuitem", { name: "Close" }).press("Enter");
  await page
    .getByRole("alertdialog", { name: "Close project?" })
    .getByRole("button", { name: "Close project" })
    .click();
  await card.getByText("Closing", { exact: true }).waitFor();
  await card.getByText("Finishing up, then moves to Closed").waitFor();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBe(0);
  await checkPageErrors(page);
});
