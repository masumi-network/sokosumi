import { expect, type Locator, type Page } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user finds a finished Task by words that are only in its result, on
// the Tasks search and from Search (Cmd+K). A user has no free way to get
// a result from someone else, so they finish their own Task with a written
// result through their own API key, as a Coworker would through the API.
// The key stays in memory: it is never logged and no screenshot is taken while it shows.

// Words in the result only: the brief and the name never say them.
const NEEDLE = "annual discount";
const RESULT = [
  "# Competitor pricing",
  "",
  "Acme charges 49 a month. Their annual discount is 20%,",
  "so a yearly plan costs 470.",
].join("\n");

// The words sit inside the excerpt's box: not cut by its line clamp. Measured
// again until it holds: the row can still be moving into place (or be replaced)
// when the URL changes, and a handle taken then reads an empty box.
async function matchInView(excerpt: Locator) {
  await expect
    .poll(
      async () => {
        // A handle that went stale rejects: measure again, not fail.
        try {
          return await excerpt.evaluate(
            (element, words) => {
              const text = [...element.childNodes].find((node) =>
                node.textContent?.includes(words),
              );
              if (!text || text.nodeType !== Node.TEXT_NODE) return false;
              const range = document.createRange();
              const at = (text.textContent ?? "").indexOf(words);
              range.setStart(text, at);
              range.setEnd(text, at + words.length);
              const match = range.getBoundingClientRect();
              const box = element.getBoundingClientRect();
              return (
                match.width > 0 &&
                match.right <= box.right + 1 &&
                match.bottom <= box.bottom + 1
              );
            },
            NEEDLE,
            { timeout: 1_000 },
          );
        } catch {
          return false;
        }
      },
      { message: `"${NEEDLE}" is cut from the excerpt`, timeout: 10_000 },
    )
    .toBe(true);
}

// The page keeps the other layout's copy, hidden.
function visibleExcerpt(page: Page) {
  return page.getByText(/annual discount is 20%/).filter({ visible: true });
}

// Phone: the floating Create task button. Tablet: open the sidebar first.
async function createOwnTask(page: Page) {
  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  const fab = page.getByRole("button", { name: "Create task" });
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  const newTaskButton = page.getByRole("button", { name: "New task" });
  await fab.or(showSidebar).or(newTaskButton).first().waitFor();
  if (await fab.isVisible()) await fab.click();
  else {
    if (await showSidebar.isVisible()) await showSidebar.click();
    await newTaskButton.click();
  }
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask
    .getByRole("textbox", { name: "Task name" })
    .fill("Compare Acme monthly pricing");
  await newTask
    .getByRole("textbox", { name: "Details" })
    .fill("Compare what Acme charges per month with our plans");
  await newTask.getByRole("button", { name: "Create task" }).click();
  await newTask.getByRole("button", { name: "Bring me to the task" }).click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
  const name = await page.getByRole("heading", { level: 1 }).innerText();
  return { id: page.url().split("/").pop() as string, name };
}

async function createApiKey(page: Page) {
  await page.goto("/developer/api-keys");
  // A click before the list lands opens nothing.
  await expect(page.getByText("Create your first API key")).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Create new API key" });
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill("E2E result");
  await dialog.getByRole("button", { name: "Create API key" }).click();
  const created = page.getByRole("dialog", { name: "New API key created" });
  await expect(created).toBeVisible();
  const key = await created
    .getByRole("button")
    .filter({ hasNotText: /^(Done|Close)$/ })
    .innerText();
  await created.getByRole("button", { name: "Done" }).click();
  return key.trim();
}

test.use(touchBelowDesktop);
test.use({ owner: { name: "E2E Tester" } });

test("finds a Task by words only in its result", async ({
  baseURL,
  signedInPage: page,
}) => {
  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  const task = await createOwnTask(page);
  expect(
    task.name.toLowerCase().includes(NEEDLE),
    "the Task's name already says the words",
  ).toBe(false);

  const key = await createApiKey(page);
  // Native fetch: no redirects, so the key goes only to the paired Core.
  const finished = await fetch(
    new URL(`/v1/tasks/${task.id}/events`, coreUrl(baseURL)),
    {
      method: "POST",
      redirect: "manual",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "COMPLETED", comment: RESULT }),
    },
  );
  expect(finished.status, "finishing the Task failed").toBe(201);

  // Tasks search: the card says the words were found in the result.
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "Backlog" })).toBeVisible();
  // Wait for /tasks client hydration before interacting with the search box.
  await page.waitForLoadState("networkidle");
  const search = page.getByRole("searchbox").first();
  if (!(await search.isVisible())) {
    await page
      .getByRole("button", { name: /search/i })
      .first()
      .click();
    await expect(search).toBeVisible();
  }
  await search.fill(NEEDLE);
  await expect(search).toHaveValue(NEEDLE);
  const card = page.getByRole("article").filter({ hasText: task.name });
  await expect(card.getByText("In result")).toBeVisible();
  await matchInView(card.getByText(/annual discount is 20%/));
  await expectNoSidewaysScroll(page);

  // List view, beside an open sidebar where there is one: the row's
  // excerpt still shows the words.
  // Phone opens a modal drawer from Show sidebar that hides View options, so only tablet opens it beside the board.
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  if (
    test.info().project.name === "tablet" &&
    (await showSidebar.isVisible())
  ) {
    await showSidebar.click();
  }
  await page.getByRole("button", { name: "View options" }).click();
  await page.getByRole("radio", { name: "List" }).click();
  await page.keyboard.press("Escape");
  await matchInView(visibleExcerpt(page));
  await expectNoSidewaysScroll(page);

  // Search (Cmd+K) offers the Tasks search for what was typed.
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "Get your Soko Bot" }),
  ).toBeVisible();
  if (test.info().project.name === "phone") {
    // Legacy clicked Show sidebar on every size, which now opens a modal drawer on phone hiding Search.
    const mobileSearch = page
      .getByTestId("header-mobile-search-trigger")
      .filter({ visible: true });
    await expect(mobileSearch).toBeVisible();
    await mobileSearch.tap();
  } else {
    const searchButton = page.getByRole("button", { name: /^Search/ }).first();
    await searchButton.or(showSidebar).first().waitFor();
    if (!(await searchButton.isVisible())) {
      await showSidebar.click();
      await expect(searchButton).toBeVisible();
    }
    await searchButton.click();
  }
  const combobox = page.getByRole("dialog").getByRole("combobox");
  await expect(combobox).toBeVisible();
  await combobox.fill(NEEDLE);
  const tasksSearch = page.getByRole("option", {
    name: `Search tasks and results for “${NEEDLE}”`,
  });
  await expect(tasksSearch).toBeVisible();
  // Nothing above it says nothing was found.
  await expect(page.getByText("No results found")).toHaveCount(0);
  await tasksSearch.click();
  await expect(page).toHaveURL(/\/tasks\?q=annual/);
  await matchInView(visibleExcerpt(page));
  await expectNoSidewaysScroll(page);

  expect(errors).toEqual([]);
});
