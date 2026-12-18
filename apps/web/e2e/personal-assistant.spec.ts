import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  createSeededMailbox,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user names their Soko Bot, first with only spaces, then for real, and
// opens its Advanced view: the empty and error states say what is missing,
// the Daily limit shows its whole number, and each schedule's controls carry
// the schedule's name. By keyboard, New schedule, Cancel and Change look keep
// focus where the user is, the time chips name their values, and Repeat and
// the animals are radio groups the arrow keys move through.
const BOT = "Atlas";

test.use(touchBelowDesktop);

/** The step's heading shows once the page has hydrated. */
async function expectStep(page: Page, path: RegExp, heading: string) {
  await page.waitForURL((url) => path.test(url.pathname));
  await page
    .getByRole("main")
    .getByRole("heading", { name: heading })
    .waitFor();
}

test("a new bot's name, memory, settings and keyboard focus work", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(180_000);
  const name = testInfo.project.name;
  const mailbox = await createSeededMailbox();
  page.setDefaultTimeout(60_000);
  const errors = collectPageErrors(page);

  await page.goto(`${baseURL}/`);
  await rejectNonEssentialCookies(page);
  await page.getByRole("link", { name: "Register" }).click();
  await expectStep(page, /\/signup/, "Create your account");

  // The server-rendered heading shows before hydration, and an address typed
  // before then is dropped. The chip proves React took it.
  const chip = page.getByRole("button", {
    name: `${mailbox.address} Change email`,
  });
  for (let attempt = 0; !(await chip.isVisible()); attempt++) {
    expect(attempt, "the email step never took the address").toBeLessThan(3);
    await page.getByRole("textbox", { name: "Email" }).fill(mailbox.address);
    await page.getByRole("button", { name: "Continue with email" }).click();
    await chip.waitFor({ timeout: 10_000 }).catch(() => {});
  }
  await page.getByRole("textbox", { name: "First name" }).fill("Mira");
  await page.getByRole("textbox", { name: "Last name" }).fill(name);
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .pressSequentially(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();

  await expectStep(page, /\/setup$/, "How do you want to work?");
  await page.getByRole("button", { name: "Continue" }).click();

  // Spaces pass the browser's `required` check, so the step says why.
  await expectStep(page, /\/setup\/assistant$/, "Name your Soko Bot");
  const nameField = page.getByRole("textbox", { name: "Name" });
  await nameField.fill("   ");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Enter a name.")).toBeVisible();
  await expect(nameField).toHaveAttribute("aria-invalid", "true");

  await nameField.fill(BOT);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: `Create ${BOT}` }).click();
  await page.waitForURL((url) =>
    /\/setup\/assistant\/connect$/.test(url.pathname),
  );
  await page.getByRole("link", { name: "Skip" }).click();
  await page.waitForURL(/\/chat\/rooms\//);
  // Wait for the bot's hello so the next page's unread count agrees between
  // server and client.
  await expect(page.getByRole("main").getByText(`I'm ${BOT}`)).toBeVisible();

  await page.goto(`${baseURL}/personal-assistant?view=advanced`);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Memory" })).toBeVisible();
  // Scoped to Memory: the MCP servers form's hidden native select has a
  // "None" option of its own.
  const memory = main.locator("section", {
    has: page.getByRole("heading", { name: "Memory" }),
  });
  await expect(memory.getByText("No memory yet.")).toBeVisible();
  await expect(memory.getByText("None", { exact: true })).toHaveCount(0);

  // The text beside the Daily limit once squeezed it to one digit on a phone
  // ("2" for 20).
  const limit = main.getByRole("spinbutton", { name: "Daily limit" });
  await limit.scrollIntoViewIfNeeded();
  await expect(limit).toHaveValue("20");
  expect(
    await limit.evaluate((el) => el.scrollWidth <= el.clientWidth),
    "the Daily limit field cuts its number",
  ).toBe(true);

  // Archive and Delete sit apart, not flush.
  const archive = await main
    .getByRole("button", { name: "Archive", exact: true })
    .boundingBox();
  const remove = await main
    .getByRole("button", { name: "Delete", exact: true })
    .boundingBox();
  expect(archive && remove).toBeTruthy();
  const sameRow = Math.abs(remove!.y - archive!.y) < 1;
  expect(
    sameRow
      ? remove!.x - (archive!.x + archive!.width) >= 8
      : remove!.y - (archive!.y + archive!.height) >= 8,
    "Archive and Delete touch",
  ).toBe(true);

  // Each schedule's controls carry its name, so a cut-off row is clear.
  await page.goto(`${baseURL}/personal-assistant`);
  const dreaming = main.getByRole("switch", {
    name: "Dreaming",
    exact: true,
  });
  await expect(dreaming).toBeVisible();
  await expect(dreaming).toHaveAttribute("aria-checked", "true");

  // By keyboard, focus follows the form and the picture dialog instead of
  // falling back to the page start.
  const newSchedule = main.getByRole("button", { name: "New schedule" });
  await newSchedule.focus();
  await page.keyboard.press("Enter");
  const scheduleName = main.getByRole("textbox", { name: "Name" });
  await expect(scheduleName).toBeFocused();
  // The chips say their value, not only "Time" and "Timezone".
  await expect(
    main.getByRole("button", { name: /^Time \d{2}:\d{2}$/ }),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: /^Timezone \S+$/ }),
  ).toBeVisible();
  await expect(main.getByRole("group", { name: "At" })).toBeVisible();

  // Repeat is one Tab stop; the arrow keys move the choice.
  const repeat = main.getByRole("radiogroup", { name: "Repeat" });
  await repeat.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowRight");
  const weekly = repeat.getByRole("radio", {
    name: "Weekly",
    checked: true,
  });
  await expect(weekly).toBeVisible();
  await expect(weekly).toBeFocused();

  // A press on Monthly that slides off before release chooses nothing
  // (WCAG 2.5.2): only a click, or an arrow key, changes Repeat.
  await repeat.getByRole("radio", { name: "Monthly" }).hover();
  await page.mouse.down();
  await scheduleName.hover();
  await page.mouse.up();
  await expect(weekly).toBeVisible();
  await expect(repeat.getByRole("radio", { name: "Monthly" })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  // A chord on Repeat moves nothing and leaves nothing behind for a later
  // focus to choose.
  await weekly.focus();
  await page.keyboard.press("Control+ArrowRight");
  await repeat.getByRole("radio", { name: "Monthly" }).focus();
  // An arrow held in another field does not make a cancelled press choose.
  await scheduleName.focus();
  await page.keyboard.down("ArrowRight");
  await repeat.getByRole("radio", { name: "Monthly" }).hover();
  await page.mouse.down();
  await scheduleName.hover();
  await page.mouse.up();
  await page.keyboard.up("ArrowRight");
  await expect(repeat.getByRole("radio", { name: "Weekly" })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  await main.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("Enter");
  await expect(newSchedule).toBeFocused();

  const changeLook = main.getByRole("button", { name: "Change look" });
  await changeLook.focus();
  await page.keyboard.press("Enter");
  const look = page.getByRole("dialog", { name: "Design the look" });
  await expect(look).toBeVisible();
  const animals = look.getByRole("radiogroup", {
    name: "Animal",
    exact: true,
  });
  const animal = animals.getByRole("radio", { checked: true });
  const before = await animal.getAttribute("aria-label");
  await animal.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(
    (previous) =>
      document.activeElement?.getAttribute("aria-checked") === "true" &&
      document.activeElement.getAttribute("aria-label") !== previous,
    before,
  );
  await page.keyboard.press("Escape");
  await expect(look).toBeHidden();
  await expect(changeLook).toBeFocused();

  expect(errors).toEqual([]);
});
