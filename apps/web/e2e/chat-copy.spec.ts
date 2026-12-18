import { expect, type Page } from "@playwright/test";

import { collectPageErrors, test, touchBelowDesktop } from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

/**
 * A new user with a one-person organization creates a first channel, typing
 * its name first and reading the permanent link it makes, and reads chat in
 * the app's own words: "Add everyone in Test Studio (1 member)", not
 * "Add all 1 members". Both add-people steps, with the people list and its
 * long mailbox address, stay inside a phone-width dialog. People are grouped
 * as People, not Humans, and Catch up never says "room".
 */
test.use({
  ...touchBelowDesktop,
  owner: { name: "Ada Tester", organization: true },
});

/** Bring the chat list into view: Chats tab on phone, sidebar Chats panel above. */
async function showChatList(page: Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const catchUp = page.getByRole("link", { name: "Catch up" });
  if (name === "phone") {
    if (await catchUp.isVisible()) return;
    await nav.getByRole("link", { name: "Chats" }).click();
    await expect(catchUp).toBeVisible();
    return;
  }
  if (await catchUp.isVisible()) return;
  const showSidebar = page.getByRole("button", { name: "Show sidebar" });
  await expect(showSidebar.or(catchUp)).toBeVisible();
  if (await showSidebar.isVisible()) await showSidebar.click();
  await expect(catchUp).toBeVisible();
}

/**
 * What sticks out of the open dialog: each element whose box passes the
 * dialog's edge, and whether the dialog itself scrolls sideways.
 */
function dialogOverflow(page: Page) {
  return page.getByRole("dialog").evaluate((dialog) => {
    const edge = dialog.getBoundingClientRect();
    const outside = [...dialog.querySelectorAll("*")]
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < edge.left - 1 || box.right > edge.right + 1)
        );
      })
      .map((el) => (el.textContent ?? el.tagName).trim().slice(0, 40));
    return {
      outside,
      scrollsSideways: dialog.scrollWidth > dialog.clientWidth + 1,
    };
  });
}

test("first channel and Catch up say chat, people and 1 member", async ({
  signedInPage: page,
}, testInfo) => {
  const name = testInfo.project.name;
  const errors = collectPageErrors(page);

  await page.goto("/chat");
  await rejectNonEssentialCookies(page);
  // Set up a Soko Bot so New direct message has >1 section and shows "People".
  // (The local disposable DB has no Coworkers seeded.)
  await page.goto("/setup/assistant");
  await page.getByRole("textbox", { name: "Name" }).fill("Atlas");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create Atlas" }).click();
  await page.waitForURL((url) =>
    /\/setup\/assistant\/connect$/.test(url.pathname),
  );
  await page.getByRole("link", { name: "Skip" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);
  await expect(page.getByRole("main").getByText("I'm Atlas")).toBeVisible();
  await page.goto("/chat");
  await showChatList(page, name);
  const newDirect = page.getByRole("button", {
    name: /^(Start a message|New direct message)$/,
  });
  await expect(newDirect).toBeVisible();
  await newDirect.click();
  const picker = page.getByRole("dialog", { name: "New direct message" });
  await expect(picker.getByText("Message yourself")).toBeVisible();
  const pickerText = await picker.innerText();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  if (name !== "phone") await showChatList(page, name);

  // First channel: name first, with the permanent link shown under it.
  await page.getByRole("button", { name: "Create channel" }).click();
  await page
    .getByRole("textbox", { name: "Name" })
    .pressSequentially("Launch Plans", { delay: 30 });
  const linkHelp =
    "Link: #launch-plans. You can't change the link later. Change link";
  await expect(page.getByText(linkHelp)).toBeVisible();
  const nameFirstFit = await dialogOverflow(page);
  const createText = await page.getByRole("dialog").innerText();

  // Then one member, in the singular, fitting the dialog.
  const createDialog = page.getByRole("dialog", { name: "Create a channel" });
  await createDialog.getByRole("button", { name: "Next", exact: true }).click();
  const addPeopleDialog = page.getByRole("dialog", {
    name: "Add people to Launch Plans",
  });
  const addEveryone = "Add everyone in Test Studio (1\u00a0member)";
  await expect(
    addPeopleDialog.getByText(addEveryone, { exact: true }),
  ).toBeVisible();
  const addEveryoneFit = await dialogOverflow(page);
  const addPeopleText = await addPeopleDialog.innerText();

  // The people list holds the user's own long mailbox address.
  await addPeopleDialog
    .getByRole("radio", { name: "Add specific people" })
    .click();
  await expect(addPeopleDialog.getByText("1 selected")).toBeVisible();
  const specificFit = await dialogOverflow(page);
  const specificText = await addPeopleDialog.innerText();

  await addPeopleDialog.getByRole("radio", { name: addEveryone }).click();
  await addPeopleDialog.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(/\/chat\/rooms\//);
  await expect(page.getByText("No messages yet")).toBeVisible();

  // Catch up, reached the way a reader would.
  if (name === "phone") {
    await page.getByRole("link", { name: "Back to chats" }).click();
    await expect(page).toHaveURL(/\/chat(\/rooms)?$/);
  }
  await showChatList(page, name);
  await page.getByRole("link", { name: "Catch up" }).click();
  await expect(page).toHaveURL(/\/chat\/catch-up$/);
  await expect(
    page.getByText(
      /Nothing new needs you since you last read your chats\.|unread messages? in \d+ chats?/,
    ),
  ).toBeVisible();
  const catchUpText = await page.getByRole("main").innerText();

  expect(createText).not.toMatch(/Handle/);
  expect(createText.indexOf("Name")).toBeLessThan(createText.indexOf("Topic"));
  expect(nameFirstFit, "create step fits the dialog").toEqual({
    outside: [],
    scrollsSideways: false,
  });
  expect(pickerText).toMatch(/\bPeople\b/);
  expect(pickerText).not.toMatch(/Humans/);
  expect(addPeopleText).not.toMatch(/Add all 1 members/);
  expect(addEveryoneFit, "add-everyone step fits the dialog").toEqual({
    outside: [],
    scrollsSideways: false,
  });
  expect(specificFit, "specific-people step fits the dialog").toEqual({
    outside: [],
    scrollsSideways: false,
  });
  expect(specificText).toMatch(/\bPeople\b/);
  expect(specificText).not.toMatch(/Humans/);
  expect(catchUpText).not.toMatch(/\brooms?\b/i);
  expect(errors).toEqual([]);
});
