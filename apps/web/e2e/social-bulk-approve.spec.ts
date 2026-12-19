import { expect } from "@playwright/test";

import {
  collectPageErrors,
  seedSocialDrafts,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user approves two posts waiting in Social's Drafts in one step. With no
// time and no account each approved post becomes a draft, so nothing can be
// published.
//
// Each test seeds its own Project and two NEEDS_APPROVAL posts directly on the
// disposable database (no time, no account), so it signs up nobody and never
// calls a paid model.
test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

test("approves two waiting posts at once", async ({
  signedInPage: page,
  seeded,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);
  const { projectName } = await seedSocialDrafts({
    organizationId: seeded.organizationId,
    ownerEmail: seeded.owner.email,
  });

  const main = page.getByRole("main");

  await page.goto("/social?tab=drafts");
  await rejectNonEssentialCookies(page);
  const selectProject = main.getByRole("button", { name: "Select project" });
  await expect(selectProject).toBeVisible();
  await selectProject.click();
  await page
    .getByRole("combobox", { name: "Find a project..." })
    .fill(projectName);
  await page.keyboard.press("Enter");
  const approveSelected = main.getByRole("button", {
    name: "Approve selected",
  });
  await expect(approveSelected).toBeVisible();
  await expect(approveSelected).toBeDisabled();

  // Each checkbox names its post and position.
  const boxes = main.getByRole("checkbox", {
    name: /^Select post \d+ of \d+ to approve: /,
  });
  await expect(boxes.nth(1), "the fixture has too few posts").toBeVisible();
  for (const box of [boxes.nth(0), boxes.nth(1)]) {
    const boxSize = await box.boundingBox();
    expect(boxSize).not.toBeNull();
    // Phone and tablet get a 24px box; desktop keeps 16px.
    expect(
      boxSize!.width,
      `the checkbox is ${boxSize!.width}px wide`,
    ).toBeGreaterThanOrEqual(size === "desktop" ? 16 : 24);
    await box.click();
  }
  await expect(main.getByText("2 selected")).toBeVisible();
  await approveSelected.click();

  const dialog = page.getByRole("alertdialog");
  await expect(
    dialog.getByRole("heading", { name: "Approve 2 posts?" }),
  ).toBeVisible();
  await expect(dialog.getByText("Becomes a draft")).toHaveCount(2);
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    "the confirmation is wider than the screen",
  ).toBe(true);
  await dialog.getByRole("button", { name: "Approve selected" }).click();

  await expect(
    dialog.getByRole("heading", { name: "Approval results" }),
  ).toBeVisible();
  await expect(dialog.getByText("Approved as a draft")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Close" }).click();

  expect(errors).toEqual([]);
});
