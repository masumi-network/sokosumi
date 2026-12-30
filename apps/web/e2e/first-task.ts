import { expect, type Page } from "@playwright/test";

/**
 * The control that creates the first Task from an empty board: the empty
 * state's New task button, or on a phone, where that one is hidden, the round
 * Create task button at the bottom.
 */
export function emptyBoardNewTask(page: Page) {
  const phone = (page.viewportSize()?.width ?? 0) < 768;
  return page
    .getByRole("main")
    .getByRole("button", { name: phone ? "Create task" : "New task" });
}

/**
 * Opens the composer on a workspace with no Tasks: the round button on a
 * phone, the sidebar's New task on wider screens.
 */
export async function openFirstTask(page: Page, size: string) {
  await expect(emptyBoardNewTask(page)).toBeVisible();
  if (size === "phone") {
    await emptyBoardNewTask(page).click();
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
