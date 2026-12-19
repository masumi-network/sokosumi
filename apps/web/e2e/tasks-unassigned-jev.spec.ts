import { expect, type Locator } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user writes a Task. New task keeps every property and the suggested
// tag in view, wrapped (the legacy "Added by Jev" UI was removed in #8641).
// The user leaves it unassigned (a Draft, so nothing runs or costs credits),
// and the board card and the task page both say "Unassigned" with the
// picker's person outline.
const TASK = "Plan the Saturday tasting flyer";
const BRIEF =
  "Write the copy for a printed flyer announcing the Saturday wine and cheese tasting event at the café, with date, time and price.";

test.use(touchBelowDesktop);

// Every property sits inside the dialog; none hides past its edge.
async function allInside(row: Locator, dialog: Locator) {
  const box = await dialog.boundingBox();
  expect(box, "New task has no box").not.toBeNull();
  const outside = await row.evaluate(
    (element, edge) =>
      [...element.querySelectorAll("button, [data-slot=badge]")]
        .map((child) => child.getBoundingClientRect())
        .filter(
          (rect) =>
            rect.width > 0 &&
            (rect.left < edge.left - 1 || rect.right > edge.right + 1),
        ).length + (element.scrollWidth > element.clientWidth + 1 ? 1 : 0),
    { left: box!.x, right: box!.x + box!.width },
  );
  expect(outside, "a property hides past the dialog edge").toBe(0);
}

test("New task wraps with Jev's tag in view, and an unassigned Task reads Unassigned", async ({
  signedInPage: page,
}, testInfo) => {
  const size = testInfo.project.name;
  const errors = collectPageErrors(page);

  // The local stack has no Redis/LLM for Jev tag suggestions, so stub one tag in-spec.
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: ["writing"] }),
    }),
  );

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();

  // Tablet: the sidebar overlays the board, so open it to reach New task and
  // close it again after creating the task.
  let openedSidebar = false;
  if (size === "tablet") {
    await page.getByRole("button", { name: "Show sidebar" }).click();
    openedSidebar = true;
  }
  await page.getByRole("button", { name: "New task" }).click();

  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("textbox", { name: "Task name" }).fill(TASK);
  await dialog.getByRole("textbox", { name: "Details" }).fill(BRIEF);

  // The suggested tag wraps inside Task properties (the legacy "Added by Jev"
  // icon/status text was removed in #8641).
  const row = dialog.getByRole("group", { name: "Task properties" });
  const tagsRegion = row.getByRole("region", { name: "Tags" });
  await expect(tagsRegion.getByText("Writing", { exact: true })).toBeVisible();
  await expect(
    tagsRegion.getByRole("button", { name: "Remove Writing" }),
  ).toBeVisible();
  await allInside(row, dialog);
  await expectNoSidewaysScroll(page);

  // Nobody assigned: the picker's outline and word. Draft, so nothing runs.
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Unassigned");
  await page.getByRole("option", { name: "Unassigned" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: Unassigned" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("combobox", { name: "Status: Draft" }),
  ).toBeVisible();
  await allInside(row, dialog);
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Task created" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  if (openedSidebar) {
    await page.getByRole("button", { name: "Hide sidebar" }).click();
  }

  // The board card names it Unassigned, with an outline, not "?".
  const backlog = page.getByRole("region", { name: "Backlog" });
  // A trial click fails while anything still covers the card.
  await backlog.getByRole("link", { name: TASK }).click({ trial: true });
  const nobody = backlog.getByRole("img", { name: "Unassigned" });
  await expect(nobody.locator("svg")).toHaveCount(1);
  await expect(nobody).toHaveText("");
  await expectNoSidewaysScroll(page);

  // The task page says the same.
  await backlog.getByRole("link", { name: TASK }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: TASK }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("combobox", { name: "Assignee: Unassigned" })
      .filter({ visible: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
