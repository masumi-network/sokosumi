import { expect, type Page } from "@playwright/test";

/**
 * Opens the composer on a workspace with no Tasks, through the control each
 * device has beside the empty state's own New task button: the floating
 * Create task button on a phone, the sidebar's New task on wider screens.
 */
export async function openFirstTask(page: Page, size: string) {
  await expect(
    page.getByRole("main").getByRole("button", { name: "New task" }),
  ).toBeVisible();
  if (size === "phone") {
    await page.getByRole("button", { name: "Create task" }).click();
    return;
  }
  const newTask = page
    .locator('[data-slot="sidebar-workspace-row"]')
    .getByRole("button", { name: "New task" });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  await expect(newTask.or(showSidebar)).toBeVisible();
  if (!(await newTask.isVisible())) await showSidebar.click();
  await newTask.click();
}
