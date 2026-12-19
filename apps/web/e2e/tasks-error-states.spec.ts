import { expect } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Tasks never leave a new user at a dead end: a board search with no match
 * names the search, a comment that fails to send says so, and an archived
 * link to a Task restored since opens the live Task.
 */
test.use(touchBelowDesktop);
test.use({ owner: { name: "Ada Tester", organization: true } });

test("search, comment and archived-link dead ends explain themselves", async ({
  page,
  context,
  baseURL,
  seeded,
}) => {
  const core = new URL(process.env.CORE_APP_BASE_URL ?? "");
  const post = async (path: string, data: object) => {
    const response = await page.request.post(new URL(path, core).href, {
      data,
      headers: { Origin: baseURL! },
      maxRedirects: 0,
    });
    expect(response.ok(), `Seeded ${path} failed (${response.status()})`).toBe(
      true,
    );
  };
  await post("/auth/sign-in/email", seeded.owner);
  await post("/auth/organization/set-active", {
    organizationId: seeded.organizationId,
  });

  // Collect console/5xx errors in-spec so intentional offline comment errors
  // are ignored without adding a global fixture exception.
  let offline = false;
  const consoleErrors: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 500) {
      const path = new URL(response.url()).pathname;
      if (path === "/api/ably/auth" && response.status() === 502) return;
      consoleErrors.push(`HTTP ${response.status()} ${path}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const url = message.location().url;
    if (
      offline &&
      (text.includes("ERR_INTERNET_DISCONNECTED") ||
        text.includes("Failed to fetch"))
    )
      return;
    if (
      text.startsWith(
        "Failed to load resource: the server responded with a status of 404",
      ) &&
      (/\/_vercel\/(speed-)?insights\/script\.js$/.test(url) ||
        url.startsWith("https://gravatar.com/avatar/"))
    )
      return;
    if (
      text.startsWith("Refused to execute script from") &&
      /\/_vercel\/(speed-)?insights\/script\.js'/.test(text)
    )
      return;
    if (
      url.startsWith(`${baseURL}/api/ably/auth?`) &&
      text.startsWith(
        "Failed to load resource: the server responded with a status of 502",
      )
    )
      return;
    if (text.includes("Ably auth failed (502):")) return;
    consoleErrors.push(url ? `${text} (${url})` : text);
  });

  const errors = collectPageErrors(page);

  // The local stack has no Redis, so suggestTaskTags throws unavailable (HTTP 503).
  await page.route("**/api/tasks/tag-suggestions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ tags: [] }),
    }),
  );

  await page.goto("/tasks");
  await rejectNonEssentialCookies(page);
  await page
    .getByRole("searchbox", { name: "Search tasks" })
    .fill("zebra podcast");
  await expect(
    page.getByRole("heading", { name: "No tasks match your search" }),
  ).toBeVisible();
  const emptySearch = page
    .getByRole("heading", { name: "No tasks match your search" })
    .locator("..");
  await expect(
    emptySearch.getByText("Nothing matches “zebra podcast”"),
  ).toBeVisible();
  // The search field has its own "Clear search" icon; use the empty state's.
  await emptySearch.getByRole("button", { name: "Clear search" }).click();
  const search = page.getByRole("searchbox", { name: "Search tasks" });
  await expect(page).not.toHaveURL(/q=/);
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();

  await page.goto("/tasks?create=true");
  const newTask = page.getByRole("dialog", { name: "New task" });
  await newTask
    .getByRole("textbox", { name: "Task name" })
    .fill("Spring newsletter subject lines");
  await newTask
    .getByRole("textbox", { name: "Details" })
    .fill("Draft three subject lines for the spring newsletter.");
  await newTask.getByRole("button", { name: "Create task" }).click();
  const goToTask = newTask.getByRole("button", {
    name: "Bring me to the task",
  });
  await goToTask.click();
  await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]{36}$/);
  const taskUrl = page.url();
  const taskId = taskUrl.split("/").at(-1);
  const title = await page.getByRole("heading", { level: 1 }).innerText();

  offline = true;
  await context.setOffline(true);
  await page.getByRole("textbox", { name: "Write a comment..." }).click();
  await page.keyboard.type("Use the bakery case.");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("Failed to post comment")).toBeVisible();
  await context.setOffline(false);
  offline = false;

  await page.getByRole("button", { name: "Archive" }).click();
  await expect(page).toHaveURL(/\/tasks(\?|$)/);
  // Archive leaves at once and archives in the background: wait for the
  // row, or the archived link still finds a live Task and opens it.
  await page.goto("/tasks/archived");
  await page.getByRole("link", { name: title }).click();
  await expect(page).toHaveURL(`/tasks/archived/${taskId}`);
  await page.getByRole("button", { name: "Restore" }).click();
  await expect(page).toHaveURL(taskUrl);

  // The archived link outlives the restore: it opens the live Task.
  await page.goto(`/tasks/archived/${taskId}`);
  await expect(page).toHaveURL(taskUrl);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);

  expect(errors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
