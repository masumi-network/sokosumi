import { expect } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A keyboard user's Task: Tab from the title lands in the details (not on the
// file drop zone, where typing went nowhere), Create moves focus to "Bring me
// to the task" and reads "Task created", and Edit opens in the title instead
// of on Cancel.
const TASK = "E2E keyboard checklist";
const DETAILS = "Copy, images, review";

test.use({
  ...touchBelowDesktop,
  owner: { name: "E2E Keys" },
});

test("Tab reaches the details, Create and Edit put focus to work", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);

  // A new workspace has no Tasks: the page holds its own New task button.
  await page
    .getByRole("main")
    .getByRole("button", { name: "New task" })
    .click();
  const dialog = page.getByRole("dialog", { name: "New task" });
  await expect(
    dialog.getByRole("textbox", { name: "Task name" }),
  ).toBeFocused();

  // Title, Tab, details: the text lands in the details.
  await page.keyboard.type(TASK);
  await page.keyboard.press("Tab");
  await page.keyboard.type(DETAILS);
  await expect(dialog.getByText(DETAILS)).toBeVisible();

  // Assign yourself, so nothing starts on its own.
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("E2E Keys");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: E2E Keys" }),
  ).toBeVisible();

  await dialog.getByRole("button", { name: "Create task" }).click();
  const goToTask = dialog.getByRole("button", {
    name: "Bring me to the task",
  });
  await expect(goToTask).toBeFocused();
  await expect(goToTask).toHaveAttribute("aria-describedby", /\S/);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: TASK }),
  ).toBeVisible();

  // Edit opens in the title, so Enter does not close it.
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  await expect(page.getByRole("textbox", { name: "Task name" })).toBeFocused();

  expect(errors).toEqual([]);
});
