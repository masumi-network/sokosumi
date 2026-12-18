import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A new user names their Soko Bot, first with only spaces, then for real, and
// opens its Advanced view: the empty and error states say what is missing,
// the Daily limit shows its whole number, and each schedule's controls carry
// the schedule's name. By keyboard, New schedule, Cancel and Change look keep
// focus where the user is, the time chips name their values, and Repeat and
// the animals are radio groups the arrow keys move through.
// Each size signs up a new throwaway user; nothing is paid for or connected.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];
const BOT = "Atlas";

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});
afterAll(() => browser.close());

/**
 * The step's heading shows once the page has hydrated. A field filled before
 * then loses its value, as the onboarding spec found.
 */
async function expectStep(page: Page, path: RegExp, heading: string) {
  await page.waitForURL(path);
  await page
    .getByRole("main")
    .getByRole("heading", { name: heading })
    .waitFor();
}

for (const { name, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("a new bot's name and memory say what is missing", async () => {
      const mailbox = await createMailbox();
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}personal-assistant-${name}-${step}.png`,
        });

      await page.goto(`${BASE_URL}/`);
      await rejectNonEssentialCookies(page);
      await page.getByRole("link", { name: "Register" }).click();
      await expectStep(page, /\/signup/, "Create your account");
      // The server-rendered heading shows before hydration, and an address
      // typed before then is dropped. The chip proves React took it.
      const chip = page.getByRole("button", {
        name: `${mailbox.address} Change email`,
      });
      for (let attempt = 0; !(await chip.isVisible()); attempt++) {
        assert.ok(attempt < 3, "the email step never took the address");
        await page
          .getByRole("textbox", { name: "Email" })
          .fill(mailbox.address);
        await page.getByRole("button", { name: "Continue with email" }).click();
        await chip.waitFor({ timeout: 10_000 }).catch(() => {});
      }
      await page.getByRole("textbox", { name: "First name" }).fill("Mira");
      await page.getByRole("textbox", { name: "Last name" }).fill(name);
      await page
        .getByRole("textbox", { name: "Code from the email" })
        .pressSequentially(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      // Register sometimes lands via /chat on /setup?next=%2Fchat.
      await expectStep(page, /\/setup(\?|$)/, "How do you want to work?");
      await page.getByRole("button", { name: "Continue" }).click();

      // Spaces pass the browser's `required` check, so the step says why.
      await expectStep(page, /\/setup\/assistant(\?|$)/, "Name your Soko Bot");
      const nameField = page.getByRole("textbox", { name: "Name" });
      await nameField.fill("   ");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByText("Enter a name.").waitFor();
      assert.equal(await nameField.getAttribute("aria-invalid"), "true");
      await shot("1-blank-name");

      await nameField.fill(BOT);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: `Create ${BOT}` }).click();
      await page.waitForURL(/\/setup\/assistant\/connect(\?|$)/);
      await page.getByRole("link", { name: "Skip" }).click();
      await page.waitForURL(/\/chat\/rooms\//);
      // Wait for the bot's hello. Loaded before it lands, the next page's
      // server render and the sidebar's client data disagree on its unread
      // count, and React reports a hydration error (#418).
      await page.getByRole("main").getByText(`I'm ${BOT}`).waitFor();

      await page.goto(`${BASE_URL}/personal-assistant?view=advanced`);
      const main = page.getByRole("main");
      await main.getByRole("heading", { name: "Memory" }).waitFor();
      // Scoped to Memory: the MCP servers form's hidden native select has a
      // "None" option of its own.
      const memory = main.locator("section", {
        has: page.getByRole("heading", { name: "Memory" }),
      });
      await memory.getByText("No memory yet.").waitFor();
      assert.equal(await memory.getByText("None", { exact: true }).count(), 0);
      await shot("2-empty-memory");

      // The text beside the Daily limit once squeezed it to one digit on a
      // phone ("2" for 20).
      const limit = main.getByRole("spinbutton", { name: "Daily limit" });
      await limit.scrollIntoViewIfNeeded();
      assert.equal(await limit.inputValue(), "20");
      assert.ok(
        await limit.evaluate((el) => el.scrollWidth <= el.clientWidth),
        "the Daily limit field cuts its number",
      );
      // Archive and Delete sit apart, not flush.
      const archive = await main
        .getByRole("button", { name: "Archive", exact: true })
        .boundingBox();
      const remove = await main
        .getByRole("button", { name: "Delete", exact: true })
        .boundingBox();
      assert.ok(archive && remove);
      // gap-2: 8px apart in one row, or 8px below when Delete wraps.
      const sameRow = Math.abs(remove.y - archive.y) < 1;
      assert.ok(
        sameRow
          ? remove.x - (archive.x + archive.width) >= 8
          : remove.y - (archive.y + archive.height) >= 8,
        "Archive and Delete touch",
      );
      await shot("3-settings");

      // Each schedule's controls carry its name, so a cut-off row is clear.
      await page.goto(`${BASE_URL}/personal-assistant`);
      const dreaming = main.getByRole("switch", {
        name: "Dreaming",
        exact: true,
      });
      await dreaming.waitFor();
      assert.equal(await dreaming.getAttribute("aria-checked"), "true");
      // A suggested app says what the bot does with it, not the vendor's blurb.
      await main.getByText("Uses it when you ask").first().waitFor();
      await shot("4-schedules");

      // By keyboard, focus follows the form and the picture dialog instead of
      // falling back to the page start.
      const focused = (locator: ReturnType<Page["getByRole"]>) =>
        locator.evaluate((el) => el === document.activeElement);
      const newSchedule = main.getByRole("button", { name: "New schedule" });
      await newSchedule.focus();
      await page.keyboard.press("Enter");
      const scheduleName = main.getByRole("textbox", { name: "Name" });
      await scheduleName.waitFor();
      assert.ok(await focused(scheduleName), "New schedule left focus behind");
      // The chips say their value, not only "Time" and "Timezone".
      await main.getByRole("button", { name: /^Time \d{2}:\d{2}$/ }).waitFor();
      await main.getByRole("button", { name: /^Timezone \S+$/ }).waitFor();
      await main.getByRole("group", { name: "At" }).waitFor();
      // Repeat is one Tab stop; the arrow keys move the choice.
      const repeat = main.getByRole("radiogroup", { name: "Repeat" });
      await repeat.getByRole("radio", { checked: true }).focus();
      await page.keyboard.press("ArrowRight");
      // Radix moves focus a tick after the key, so wait for the choice.
      const weekly = repeat.getByRole("radio", {
        name: "Weekly",
        checked: true,
      });
      await weekly.waitFor();
      assert.ok(await focused(weekly), "ArrowRight left Repeat's choice");
      // A press on Monthly that slides off before release chooses nothing
      // (WCAG 2.5.2): only a click, or an arrow key, changes Repeat.
      await repeat.getByRole("radio", { name: "Monthly" }).hover();
      await page.mouse.down();
      await scheduleName.hover();
      await page.mouse.up();
      await repeat
        .getByRole("radio", { name: "Weekly", checked: true })
        .waitFor();
      assert.equal(
        await repeat
          .getByRole("radio", { name: "Monthly" })
          .getAttribute("aria-checked"),
        "false",
        "a cancelled press chose Monthly",
      );
      // A chord on Repeat moves nothing and leaves nothing behind for a
      // later focus to choose.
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
      assert.equal(
        await repeat
          .getByRole("radio", { name: "Weekly" })
          .getAttribute("aria-checked"),
        "true",
        "a chord or a held arrow let Monthly be chosen",
      );
      await shot("5-new-schedule");
      await main.getByRole("button", { name: "Cancel" }).focus();
      await page.keyboard.press("Enter");
      await newSchedule.waitFor();
      assert.ok(await focused(newSchedule), "Cancel dropped focus");

      const changeLook = main.getByRole("button", { name: "Change look" });
      await changeLook.focus();
      await page.keyboard.press("Enter");
      const look = page.getByRole("dialog", { name: "Design the look" });
      await look.waitFor();
      const animals = look.getByRole("radiogroup", {
        name: "Animal",
        exact: true,
      });
      const animal = animals.getByRole("radio", { checked: true });
      const before = await animal.getAttribute("aria-label");
      await animal.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        (name) =>
          document.activeElement?.getAttribute("aria-checked") === "true" &&
          document.activeElement.getAttribute("aria-label") !== name,
        before,
      );
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Design the look" }).waitFor({
        state: "detached",
      });
      assert.ok(await focused(changeLook), "Change look dropped focus");

      await context.close();
      assert.deepEqual(errors, []);
    });
  });
}
