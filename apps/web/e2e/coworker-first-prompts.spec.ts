import { expect } from "@playwright/test";

import { showChatList } from "./chat-list.ts";
import {
  collectPageErrors,
  seedChatCoworker,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new user opens a first chat with the Coworker Hannah. The empty chat
 * offers Hannah's example requests; a tap adds one to the draft after what
 * the user typed, and nothing is sent.
 */
test.use({
  ...touchBelowDesktop,
  owner: { organization: true },
});

test("an empty Coworker chat offers example requests that fill the draft", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);
  await seedChatCoworker();

  await page.goto("/");
  await rejectNonEssentialCookies(page);
  if (name === "phone" || name === "tablet") {
    await showChatList(page, name);
  }
  // The chat list redraws once rooms load; a tap before that can be lost.
  await expect(page.getByText("No direct messages yet.")).toBeVisible();
  // With no direct messages yet the sidebar renders "Start a message" instead of "New direct message".
  await page.getByRole("button", { name: "Start a message" }).click();
  await page.getByRole("button", { name: /^(HA )?Hannah AI coworker/ }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);

  const prompts = page.getByRole("list", { name: "Try asking Hannah" });
  await expect(prompts).toBeVisible();
  const firstPrompt = prompts.getByRole("button").first();
  const composer = page.getByRole("textbox", { name: "Message Hannah" });
  await composer.click();
  await composer.pressSequentially("Hi", { delay: 30 });
  await firstPrompt.click();

  await expect(composer, "draft kept").toContainText(/^Hi /);
  await expect(composer, "prompt added to the draft").toContainText(
    /^Hi .{11,}/,
  );
  await expect(
    page.getByText("No messages yet"),
    "nothing was sent",
  ).toBeVisible();
  await page.screenshot({
    path: `e2e/results/${name}-coworker-first-prompts.png`,
  });

  expect(errors).toEqual([]);
});
