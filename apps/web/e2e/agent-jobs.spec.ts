import { expect } from "@playwright/test";

import {
  collectPageErrors,
  expectNoSidewaysScroll,
  seedAgentJob,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * Your jobs for a signed-in user with at least one job with one agent: a
 * search with no match names the query, announces it and offers Clear
 * search, which empties the field and the URL, keeps focus in the field and
 * brings the list back. Read only; nothing is run, paid or changed.
 */
const MISS = "e2e-no-such-job";

test.use(touchBelowDesktop);

test("a job search with no match names it and clears", async ({
  signedInPage: page,
  seeded,
}, testInfo) => {
  const size = testInfo.project.name;
  const { agentId } = await seedAgentJob(seeded.owner.email);
  const errors = collectPageErrors(page);

  await page.goto(`/agents/${agentId}`);
  await rejectNonEssentialCookies(page);
  await page
    .getByRole("link", { name: /^Your \d+ jobs? with this agent$/ })
    .click();
  await page.waitForURL(/\/jobs(\/|$|\?)/);

  const search = page.getByRole("textbox", { name: "Search jobs..." });
  const list = page.locator("aside").filter({ has: search });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(1);
  // With two panes the first job opens on the right by itself. Typing
  // before that lands races it (the search URL update undoes it, and the
  // pane keeps its spinner), which is a separate, older issue.
  if (size === "desktop") await page.waitForURL(/\/jobs\/[^/?]+/);
  // The loading label clears once the list and any job pane are in.
  await expect(page.locator("#agent-loading-status")).toHaveText("");
  // The search status stands empty before any search.
  const status = list.getByRole("status");
  await expect(status).toHaveText("");

  await search.fill(MISS);
  await expect(status).toHaveText(`No jobs match “${MISS}”.`);
  await expect(page).toHaveURL((url) => url.searchParams.get("query") === MISS);
  await expect(rows, "a miss lists no jobs").toHaveCount(0);
  await expect(
    list.getByText(/^\d+ of \d+ jobs?$/),
    "a miss shows no count",
  ).toHaveCount(0);

  // The field's × shares the name; this is the one under the message.
  await list
    .getByRole("button", { name: "Clear search" })
    .filter({ hasText: "Clear search" })
    .click();
  await expect(page).toHaveURL((url) => !url.searchParams.get("query"));
  await expect(search).toHaveValue("");
  await expect(search, "focus returns to the search field").toBeFocused();
  await expect(rows, "the list comes back").toHaveCount(1);
  await expect(status).toHaveText("");

  await expectNoSidewaysScroll(page);
  expect(errors, "no page errors").toEqual([]);
});
