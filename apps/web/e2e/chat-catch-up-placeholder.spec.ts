import { expect } from "@playwright/test";

import { showChatList } from "./chat-list.ts";
import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new user opens Catch up before any room exists. From the click until the
 * first-visit message, the overview shows one placeholder shape only: the
 * route's loading shell and the overview's own wait are the same card, and the
 * first-steps read no longer swaps in a second one after the summary.
 */
test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

test("Catch up shows one placeholder shape until the first-visit message", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/chat");
  await rejectNonEssentialCookies(page);
  // Retries a phone tap lost to hydration, opens the sidebar only when
  // it is closed, and waits for the list's Catch up row.
  await showChatList(page, name);

  // Every busy placeholder in the page column, once per frame, by shape.
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { placeholders: Set<string> }).placeholders = seen;
    const tick = () => {
      const main = document.querySelector("main");
      for (const busy of main?.querySelectorAll("[aria-busy]") ?? []) {
        seen.add(
          busy.closest("[data-testid]")?.getAttribute("data-testid") ??
            "unnamed",
        );
      }
      if (main?.querySelector("[data-testid=chat-unread-view-loading]")) {
        seen.add("chat-unread-view-loading");
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
  await page.getByRole("link", { name: "Catch up" }).click();
  await expect(page.getByText("Nothing to catch up on yet")).toBeVisible();
  const placeholders = await page.evaluate(() => [
    ...(window as unknown as { placeholders: Set<string> }).placeholders,
  ]);

  // Seen at all depends on timing; any other shape is the swap.
  expect(
    placeholders.filter((shape) => shape !== "catch-up-placeholder"),
  ).toEqual([]);
  expect(errors).toEqual([]);
});
