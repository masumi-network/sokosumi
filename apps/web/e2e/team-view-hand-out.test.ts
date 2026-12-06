import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Hand out work from the Team view: a new owner and a teammate who joins by
 * the invite link. On Calendar > Team the owner clicks the + on the
 * teammate's day next week; New task opens with the teammate as assignee and
 * that day as due date. A phone has no +: its narrow cell opens the Day.
 * Free only: a Task for a member stays a Draft.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const TASK = "Review the pricing page copy";

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function joinByInviteLink(page: Page, inviteLink: string) {
  const mailbox = await createMailbox();
  await page.goto(inviteLink);
  await page.getByRole("button", { name: "Create an account" }).click();
  await page
    .getByRole("button", { name: "Reject non-essential" })
    .click({ timeout: 15_000 })
    .catch(() => {});
  await page.locator('[data-testid="auth-field-email"]').fill(mailbox.address);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByRole("textbox", { name: "First name" }).fill("Jonas");
  await page.getByRole("textbox", { name: "Last name" }).fill("Weber");
  await page
    .getByRole("textbox", { name: "Code from the email" })
    .fill(await mailbox.nextCode());
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: /^Join / }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/join"));
}

async function openTeamView(page: Page, isPhone: boolean) {
  if (isPhone) {
    const tabs = page.getByRole("navigation", { name: "Main navigation" });
    await tabs.getByRole("link", { name: "You", exact: true }).click();
    await page.getByTestId("you-calendar").click();
  } else {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Calendar", exact: true })
      .click();
    await page.getByRole("link", { name: "Calendar", exact: true }).click();
  }
  await page.waitForURL(/\/calendar/);
  await page.getByRole("radio", { name: "Team" }).click();
  await page.getByTestId("calendar-team").waitFor();
}

async function assertNoOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the screen`);
}

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("the + on a teammate's day opens New task for them, due that day", async () => {
      const contextOptions = { viewport, isMobile, hasTouch: isMobile };
      const ownerContext = await browser.newContext(contextOptions);
      const teammateContext = await browser.newContext(contextOptions);
      const owner = await ownerContext.newPage();
      const errors: string[] = [];
      owner.on("pageerror", (e) => errors.push(e.message));

      const inviteLink = await signUpWithOrganization(owner, BASE_URL, {
        inviteLink: true,
      });
      await joinByInviteLink(await teammateContext.newPage(), inviteLink);

      await openTeamView(owner, name === "phone");

      if (name === "phone") {
        // No + anywhere on a phone; a tap on a cell opens that person's Day.
        await owner.getByText("Ada Tester").first().waitFor();
        const anyHand = owner.getByRole("button", { name: /^New task for / });
        assert.equal(await anyHand.count(), 0, "a phone cell has no +");
        const dayButtons = await owner
          .getByRole("button", { name: /^Open .+ day, / })
          .all();
        assert.ok(dayButtons.length > 0, "the Team grid has day buttons");
        for (const button of dayButtons) {
          const bounds = await button.boundingBox();
          assert.ok(
            bounds && bounds.width >= 40 && bounds.height >= 40,
            "each phone day target measures at least 40×40 CSS px",
          );
        }
        await assertNoOverflow(owner);
        await owner.screenshot({
          path: `${RESULTS_DIR}team-view-hand-out-${name}.png`,
        });
        await ownerContext.close();
        await teammateContext.close();
        return;
      }

      // Everyone in the organization is a row once ticked in People, which
      // sits in the sidebar; on a tablet the sidebar opens as a sheet.
      const showSidebar = owner.getByRole("button", { name: "Show sidebar" });
      const sheet = await showSidebar.isVisible();
      if (sheet) await showSidebar.click();
      const person = owner.getByRole("checkbox", { name: /Jonas Weber/ });
      if (!(await person.isChecked())) await person.click();
      if (sheet) await owner.keyboard.press("Escape");
      const hands = owner.getByRole("button", {
        name: /^New task for Jonas Weber on /,
      });

      // Next week's Wednesday: always ahead of today.
      const hand = hands.nth(7);
      const label = (await hand.getAttribute("aria-label")) ?? "";
      const day = label.replace(/^.* on \w+, /, "");
      await hand.hover();
      await hand.click();

      const newTask = owner.getByRole("dialog", { name: "New task" });
      await newTask.waitFor();
      assert.match(
        await newTask.getByRole("combobox", { name: /^Assignee:/ }).innerText(),
        /Jonas Weber/,
      );
      await newTask.getByRole("button", { name: `Due ${day}` }).waitFor();
      // Nothing is due for a new teammate yet and nobody is away: no note.
      await owner.waitForLoadState("networkidle");
      assert.equal(await owner.getByTestId("hand-out-note").count(), 0);
      await assertNoOverflow(owner);
      await owner.screenshot({
        path: `${RESULTS_DIR}team-view-hand-out-${name}.png`,
      });

      await newTask.getByRole("textbox", { name: "Task name" }).fill(TASK);
      // A Calendar Task needs a home; the first choice is "No project".
      await newTask.getByRole("combobox", { name: "Project" }).click();
      await owner.keyboard.press("Enter");
      await newTask.getByRole("button", { name: "Create task" }).click();
      await newTask
        .getByRole("button", { name: "Bring me to the task" })
        .click();
      await owner.getByText(TASK).first().waitFor();
      await owner.getByText(day).first().waitFor();

      assert.deepEqual(errors, []);
      await ownerContext.close();
      await teammateContext.close();
    });
  });
}
