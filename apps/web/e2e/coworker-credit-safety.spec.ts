import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  seedCoworkerCreditSafety,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// Verifies the third-party Coworker credit safety Variant A surfaces
// (TaskSpendApprovalBar, TaskPaymentDisputeStrip, and
// TaskCoworkerSafetyPreview) against disposable database fixtures seeded per
// test.
test.use(touchBelowDesktop);
test.use({ owner: { organization: true } });

test("renders Task spend approval bar, Masumi dispute strip, and third-party composer preview without overflow or page errors", async ({
  signedInPage: page,
  seeded,
}, testInfo) => {
  const name = testInfo.project.name;
  const { coworkerName, approvalTaskId, disputeTaskId } =
    await seedCoworkerCreditSafety({
      email: seeded.owner.email,
      organizationId: seeded.organizationId,
    });
  const errors = collectPageErrors(page);

  await page.goto(`/tasks/${approvalTaskId}`);
  await rejectNonEssentialCookies(page);
  const bar = page.getByRole("region", {
    name: "Coworker spend approval",
  });
  await expect(bar).toBeVisible();
  await expectNoSidewaysScroll(page);

  const moreButton = bar.getByRole("button", {
    name: "More approval options",
  });
  await expect(moreButton).toBeVisible();
  await moreButton.click();
  const raiseCap = page.getByRole("button", {
    name: "Raise daily cap…",
  });
  await expect(raiseCap).toBeVisible();
  await raiseCap.click();
  const raiseCapDialog = page.getByRole("dialog");
  await expect(raiseCapDialog).toBeVisible();
  await raiseCapDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(raiseCapDialog).toBeHidden();

  await page.goto(`/tasks/${disputeTaskId}`);
  const strip = page.getByRole("region", {
    name: "Masumi payment dispute window",
  });
  await expect(strip).toBeVisible();
  await expectNoSidewaysScroll(page);

  const disputeButton = strip.getByRole("button", {
    name: "Request dispute",
  });
  await expect(disputeButton).toBeVisible();
  await disputeButton.click();
  const disputeDialog = page.getByRole("dialog", {
    name: "Request a Masumi dispute",
  });
  await expect(disputeDialog).toBeVisible();
  const reasonBox = disputeDialog.getByLabel("Reason (optional)");
  await expect(
    reasonBox,
    "dispute reason maxLength should match Core schema (500)",
  ).toHaveAttribute("maxlength", "500");
  await disputeDialog.getByRole("button", { name: "Cancel" }).click();
  await expect(disputeDialog).toBeHidden();

  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const fab = page.getByRole("button", { name: "Create task" });
  if (await fab.isVisible()) await fab.click();
  else {
    const showSidebar = page.getByRole("button", { name: "Show sidebar" });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await page.getByRole("button", { name: "New task" }).click();
  }
  const newTaskDialog = page.getByRole("dialog", { name: "New task" });
  await expect(newTaskDialog).toBeVisible();
  await newTaskDialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.getByRole("option", { name: new RegExp(coworkerName) }).click();
  const preview = newTaskDialog.getByRole("region", {
    name: "Third-party Coworker safety",
  });
  await expect(preview).toBeVisible();
  const autoApprove = preview.getByRole("checkbox", {
    name: "Auto-approve charges within this Task cap",
  });
  const capField = preview.getByLabel("Task credit cap");
  await capField.fill("");
  await expect(autoApprove).toBeDisabled();
  await capField.fill("15");
  await expect(autoApprove).toBeEnabled();
  await expectNoSidewaysScroll(page);

  expect(errors, `${name}: unexpected page errors`).toEqual([]);
});
