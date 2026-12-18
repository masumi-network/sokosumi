import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A signed-in user's only Project, hidden: the Open view says it has no open
 * projects and links to Hidden, instead of claiming there are none. On the
 * way, the brand card's two actions are the same size on a phone.
 */
const PROJECT = "E2E bakery spring";

test.use(touchBelowDesktop);

test("a hidden only project leaves Open pointing to Hidden", async ({
  signedInPage: page,
}, testInfo) => {
  const errors = collectPageErrors(page);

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
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Continue" }).click();
  await wizard.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/\/projects\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();

  // Both brand card actions share the same height: 40px on a phone.
  const generate = await page
    .getByRole("button", { name: "Generate from website" })
    .boundingBox();
  const upload = await page
    .getByRole("button", { name: "Upload" })
    .boundingBox();
  expect(generate, "Generate from website is on screen").not.toBeNull();
  expect(upload, "Upload is on screen").not.toBeNull();
  expect(upload!.height, "Upload as tall as Generate").toBe(generate!.height);
  if (testInfo.project.name === "phone") {
    expect(upload!.height).toBe(40);
  }

  await page.goto("/projects");
  const card = page.getByRole("article").filter({ hasText: PROJECT });
  await card.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Hide" }).click();
  await expect(card).toBeHidden();

  // The card leaves at once; "No open projects" only renders once the Hide is
  // saved and the page re-reads Core (an optimistic empty list still says
  // "No projects yet"). Then a reload shows it was kept.
  const noOpen = page.getByRole("heading", { name: "No open projects" });
  await expect(noOpen).toBeVisible();
  await page.reload();
  await expect(noOpen).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No projects yet" }),
  ).toBeHidden();

  await page.getByRole("link", { name: "Show hidden projects" }).click();
  await expect(page).toHaveURL(/\/projects\?state=hidden$/);
  await expect(card).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("brand card Upload is as wide as Generate on phone", async ({
  signedInPage: page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "phone layout check");
  // App bug: project-brand-card.tsx uses `grow` without `basis-0` on both
  // buttons, so flexbox adds equal extra space instead of matching widths
  // (Generate 213.84px vs Upload 109.16px at 375px).
  test.fail();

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
  await expect(page).toHaveURL(/\/projects\/[^/?]+$/);
  await expect(
    page.getByRole("heading", { level: 1, name: PROJECT }),
  ).toBeVisible();

  const generate = await page
    .getByRole("button", { name: "Generate from website" })
    .boundingBox();
  const upload = await page
    .getByRole("button", { name: "Upload" })
    .boundingBox();
  expect(generate, "Generate from website is on screen").not.toBeNull();
  expect(upload, "Upload is on screen").not.toBeNull();
  expect(upload!.height).toBe(40);
  expect(upload!.width, "Upload as wide as Generate").toBe(generate!.width);

  expect(errors).toEqual([]);
});
