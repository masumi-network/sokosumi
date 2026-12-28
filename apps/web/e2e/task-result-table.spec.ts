import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new user saves a table from a Task's activity as a Files Table: a Draft
 * Task for themselves (no Coworker runs), a comment holding an invented
 * Markdown table, Save as table, then Open table. ZIP codes with leading zeros
 * and amounts with a currency sign stay as written. While the comment is
 * collapsed the action is hidden and the preview starts at the header; after
 * a new comment remounts the row it still links to the same Table, and
 * keyboard focus on a link below the clamp stays visible.
 */
const TABLE = [
  "| Company | ZIP | Employees | Budget |",
  "| --- | --- | --- | --- |",
  "| Northwind Labs | 01234 | 12 | $1,200 |",
  "| Quarry Bikes | 00420 | 45 | $3,000 |",
  "| Blue Fern Studio | 98765 | 300 | $8,500 |",
  "| Harbor Cafe | 02139 | 8 | $450 |",
  "| Lumen Print | 10001 | 22 | $2,100 |",
  "| Oak & Ash | 07030 | 5 | $900 |",
];

test.use(touchBelowDesktop);

test("a new user saves a table from a Task comment as a Files Table", async ({
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);
  // Avoid external Google favicon redirect -> 404 for the synthetic example.com link.
  await page.route(
    /https:\/\/(www\.google\.com\/s2\/favicons|t\d+\.gstatic\.com\/faviconV2)/,
    (route) => route.fulfill({ status: 204, body: "" }),
  );

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(
    page.getByRole("button", { name: "View options" }),
  ).toBeVisible();

  // A Draft for themselves: nothing runs and no credits are spent.
  await page.keyboard.press("Alt+N");
  const dialog = page.getByRole("dialog", { name: "New task" });
  await dialog.getByRole("combobox", { name: /^Assignee:/ }).click();
  await page.keyboard.type("Playwright");
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Assignee: Playwright" }),
  ).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Task name" })
    .fill("Collect expo lead list");
  await dialog
    .getByRole("textbox", { name: "Details" })
    .fill("Collect expo lead list for follow-up");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await dialog.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);

  const comment = page.getByRole("textbox", { name: "Write a comment..." });
  await comment.click();
  for (const [i, line] of TABLE.entries()) {
    if (i) await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(line);
  }
  await page.getByRole("button", { name: "Submit" }).click();

  // The saved comment (not its optimistic stand-in) carries the action.
  const saved = '[data-message-id]:not([data-message-id^="optimistic:"])';
  const tableRow = page.locator(saved).filter({ hasText: "Northwind Labs" });
  await expect(tableRow).toBeVisible();

  // Collapsed: the preview starts at the header and the action is out of
  // sight and reach (hidden, not faded), so only Expand shows.
  const expand = tableRow.getByRole("button", { name: "Expand" });
  await expect(expand).toBeVisible();
  const action = tableRow.locator("[data-table-action]");
  await expect(action).toBeAttached();
  await expect(action).toBeHidden();
  await expect(action).toHaveAttribute("inert", "");
  const clampTop = await tableRow
    .getByText("Company", { exact: true })
    .evaluate((cell) => {
      const clamp = cell.closest<HTMLElement>("[style]");
      return clamp ? clamp.scrollTop : -1;
    });
  expect(clampTop, "collapsed preview is scrolled").toBe(0);

  const save = tableRow.getByRole("button", { name: "Save as table" });
  await expand.click();
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByText("Saved 6 rows to a new table.")).toBeVisible();
  const link = tableRow.getByRole("link", { name: "Open table" });
  const href = await link.getAttribute("href");
  expect(href ?? "").toMatch(/^\/tables\//);

  // A new activity event remounts the comment. Its link sits below the
  // clamp: keyboard focus reaches it and shows it, and never lands on the
  // hidden table action.
  await comment.click();
  for (const [i, line] of [
    "Next steps for the expo list:",
    "Call Northwind on Monday",
    "Send Quarry the brochure",
    "Book a demo with Blue Fern",
    "Ask Harbor about catering",
    "Quote Lumen for print",
    "Visit Oak & Ash in March",
    "[Outreach guide](https://example.com/outreach-guide)",
  ].entries()) {
    if (i) await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(line);
  }
  await page.getByRole("button", { name: "Submit" }).click();
  const linkRow = page.locator(saved).filter({ hasText: "Outreach guide" });
  await expect(linkRow.getByRole("button", { name: "Expand" })).toBeVisible();
  const guide = linkRow.getByRole("link", { name: "Outreach guide" });

  await comment.focus();
  const visited: string[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Shift+Tab");
    visited.push(
      await page.evaluate(
        () => document.activeElement?.textContent?.trim() ?? "",
      ),
    );
    if (await guide.evaluate((a) => a === document.activeElement)) break;
  }
  expect(
    await guide.evaluate((a) => a === document.activeElement),
    `focus never reached the link: ${visited.join(" | ")}`,
  ).toBe(true);
  expect(visited).not.toContain("Save as table");
  const shown = await guide.evaluate((a) => {
    const box = a.getBoundingClientRect();
    const clamp = a.closest<HTMLElement>("[style]");
    const frame = clamp?.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    return (
      !!frame &&
      box.top >= frame.top &&
      box.bottom <= frame.bottom &&
      !!hit &&
      a.contains(hit)
    );
  });
  expect(shown, "focused link is hidden by the clamp").toBe(true);

  // The table comment mounted again: same Table, no second save.
  if (await expand.isVisible()) await expand.click();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", href!);
  await expect(save).toBeHidden();

  // Opened inline, from the row that mounted again.
  await link.click();
  await expect(page).toHaveURL(/\/tables\//);
  const grid = page.getByRole("grid");
  for (const value of ["01234", "00420", "$1,200", "Quarry Bikes"]) {
    await expect(grid.getByRole("gridcell", { name: value })).toBeVisible();
  }

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
