import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { joinByInviteLink, signUpWithOrganization } from "./sign-up.ts";

/**
 * Find a time: an owner and a teammate (who joins by the Organization's
 * invite link, so no invite email is sent). The owner starts a New event in
 * the Calendar's two-week agenda and adds the teammate as a guest: the form
 * offers times with no visible conflict, names who it cannot check (neither
 * has a connected calendar), and a click on a time sets the date and start. Nothing is saved.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

for (const { name, isMobile, ...viewport } of PROJECTS) {
  describe(name, () => {
    let browser: Browser;
    beforeAll(async () => {
      mkdirSync(RESULTS_DIR, { recursive: true });
      browser = await chromium.launch();
    });
    afterAll(() => browser.close());

    test("New event suggests times when everyone is free", async () => {
      const contextOptions = {
        viewport,
        isMobile,
        hasTouch: isMobile,
        timezoneId: "America/Los_Angeles",
      };
      const owner = await (await browser.newContext(contextOptions)).newPage();
      const teammate = await (
        await browser.newContext(contextOptions)
      ).newPage();
      owner.setDefaultTimeout(60_000);
      const errors: string[] = [];
      owner.on("pageerror", (e) => errors.push(e.message));

      const inviteLink = await signUpWithOrganization(owner, BASE_URL, {
        inviteLink: true,
      });
      await joinByInviteLink(teammate, inviteLink);

      // Two weeks always hold a free weekday hour, whatever the clock says.
      await owner.goto(`${BASE_URL}/calendar?view=agenda`);
      await owner.getByRole("button", { name: "New event" }).click();
      await owner
        .getByRole("textbox", { name: "Title" })
        .fill("Plan the launch");
      await owner
        .getByRole("textbox", { name: "Add an e-mail address" })
        .fill("Jonas");
      await owner.getByRole("button", { name: /^Jonas Weber/ }).click();

      const box = owner.getByTestId("calendar-find-a-time");
      await box.getByText("No conflicts we can see").waitFor();
      const slots = box.getByRole("button");
      assert.equal(await slots.count(), 3);
      assert.match(
        await box.innerText(),
        /Calendars we can't see: you, Jonas Weber\./,
      );

      const first = slots.first();
      const label = await first.innerText();
      await first.click();
      assert.equal(await first.getAttribute("aria-pressed"), "true");
      // The chip reads "Thu, Dec 3, 8:00 AM" (or 08:00); Start holds 24-hour time.
      const [, hour = "0", minute = "00", half] =
        label.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?$/) ?? [];
      const hours = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
      assert.equal(
        await owner.locator('input[type="time"]').first().inputValue(),
        `${String(half ? hours : Number(hour)).padStart(2, "0")}:${minute}`,
      );

      const overflow = await owner.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways scroll");
      await owner.screenshot({
        path: `${RESULTS_DIR}calendar-find-a-time-${name}.png`,
      });
      assert.deepEqual(errors, []);
    });
  });
}
