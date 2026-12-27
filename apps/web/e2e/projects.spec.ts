import { expect } from "@playwright/test";

import { checkPageErrors, openDocument, test } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

const PROJECT = "E2E bakery launch";
// Long enough that an unbounded editor runs past the screen at every size.
const DESIGN_MD = `# Bakery\n\n${Array.from(
  { length: 120 },
  (_, i) => `- Rule ${i + 1}: warm photos, plain words.`,
).join("\n")}\n`;

test("create a project, reject an empty DESIGN.md, upload and edit DESIGN.md, hide, show and close it", async ({
  signedInPage: page,
}) => {
  test.setTimeout(60_000);
  const size = test.info().project.name;
  const viewport = page.viewportSize()!;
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
  // Empty files are rejected locally before hitting Blob storage.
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

  // Clear the rejected empty file so the dropzone accepts the real upload.
  await page.getByRole("button", { name: "Remove selected file" }).click();
  // Upload a long DESIGN.md and assert Ready on the Brand card itself (a
  // page-wide "Ready" match passes after a failed upload).
  await page.getByRole("button", { name: "Upload" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "DESIGN.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(DESIGN_MD),
  });
  const brandCard = page.getByTestId("project-brand-card");
  await expect(brandCard.getByText("Ready", { exact: true })).toBeVisible();
  // A new DESIGN.md remounts the brand card and refreshes the page, which
  // can close a menu opened during it: open it again until Edit holds.
  for (let attempt = 1; ; attempt++) {
    await page.getByRole("button", { name: "Brand actions" }).click();
    try {
      await page
        .getByRole("menuitem", { name: "Edit" })
        .click({ timeout: 5_000 });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      await page.keyboard.press("Escape");
    }
  }
  await expect(page).toHaveURL(/\/design-md\/edit$/);
  const editor = page
    .getByRole("textbox", { name: "Edit DESIGN.md" })
    .filter({ visible: true });
  await expect(editor).toBeVisible();
  const save = page.getByRole("button", { name: "Save" });
  const editorBox = await editor.boundingBox();
  const saveBox = await save.boundingBox();
  expect(editorBox && saveBox, "editor and Save are on screen").toBeTruthy();
  // The editor scrolls inside itself: it ends above the Save bar and the
  // Save bar stays on the screen.
  expect(
    editorBox!.y + editorBox!.height,
    `editor ends at ${editorBox!.y + editorBox!.height}, Save starts at ${saveBox!.y}`,
  ).toBeLessThanOrEqual(saveBox!.y);
  expect(saveBox!.y + saveBox!.height).toBeLessThanOrEqual(viewport.height);

  if (size === "phone") {
    // Dismiss any open toast (empty-file error, uploaded, subscription) before
    // shrinking to landscape so it cannot intercept the Cancel click at 568x320.
    const notifications = page.getByRole("region", { name: /Notifications/ });
    const closeToast = notifications
      .getByRole("button", { name: "Close toast" })
      .first();
    await expect(async () => {
      if (await closeToast.isVisible()) {
        await closeToast.click();
      }
      await expect(closeToast).toBeHidden({ timeout: 500 });
    }).toPass();
    // A phone held sideways: too short for the editor to fit, so the page
    // scrolls to it, and it still takes text.
    await page.setViewportSize({ width: 568, height: 320 });
    await editor.scrollIntoViewIfNeeded();
    const short = await editor.boundingBox();
    expect(short, "editor is on screen sideways").toBeTruthy();
    expect(
      short!.height,
      `editor is ${short!.height}px tall sideways`,
    ).toBeGreaterThanOrEqual(96);
    expect(
      short!.y >= 0 && short!.y < 320,
      `editor starts at ${short!.y}`,
    ).toBe(true);
    await editor.click();
    await page.keyboard.type("Sideways note.");
    await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save" }),
      "typing sideways makes Save available",
    ).toBeEnabled();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard changes" }).click();
    await expect(page).toHaveURL(/\/design-md$/);
    await page.setViewportSize(viewport);
  } else {
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/design-md$/);
  }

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
  const card = page.getByRole("row").filter({ hasText: PROJECT });
  const moreActions = card.getByRole("button", { name: "More actions" });
  await expect(moreActions).toBeVisible();
  // Wait for hydration: Radix drops the first Enter if pressed before the menu attaches.
  await expect(async () => {
    if ((await moreActions.getAttribute("aria-expanded")) !== "true") {
      await moreActions.press("Enter");
    }
    await expect(page.getByRole("menuitem", { name: "Hide" })).toBeVisible({
      timeout: 1_000,
    });
  }).toPass();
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
  // A narrow list moves the note under the title.
  await card
    .getByText("Finishing up, then moves to Closed")
    .filter({ visible: true })
    .waitFor();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBe(0);
  await checkPageErrors(page);
});
