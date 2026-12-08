import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { signUpWithOrganization } from "./sign-up.ts";

/**
 * Copy free times: a new user opens the Calendar's two-week agenda, presses
 * Copy free times › 1 hour and gets one line per day with free time plus the
 * time zone on the clipboard. Nothing is saved.
 */
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const ZONE = "America/Los_Angeles";

/** "Mon, Dec 7" labels of the next weekdays in ZONE; today counts while an hour is left. */
function nextWeekdays(now: Date, count: number): string[] {
  const part = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone: ZONE, ...options }).format(
      date,
    );
  const [hours = 0, minutes = 0] = part(now, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .split(":")
    .map(Number);
  const labels: string[] = [];
  for (let day = 0; labels.length < count; day++) {
    const date = new Date(now.getTime() + day * 86_400_000);
    if (["Sat", "Sun"].includes(part(date, { weekday: "short" }))) continue;
    if (day === 0 && hours * 60 + minutes > 17 * 60) continue;
    labels.push(
      part(date, { weekday: "short", month: "short", day: "numeric" }),
    );
  }
  return labels;
}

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

    test("Copy free times puts your free hours on the clipboard", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
        timezoneId: ZONE,
      });
      await context.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: BASE_URL,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      await signUpWithOrganization(page, BASE_URL);

      // Two weeks always hold a free weekday hour, whatever the clock says.
      await page.goto(`${BASE_URL}/calendar?view=agenda&timezone=${ZONE}`);
      await page.getByRole("button", { name: "Copy free times" }).click();
      await page
        .getByText("Only calendars Sokosumi can see count.", { exact: false })
        .waitFor();
      await page.getByRole("button", { name: "1 hour" }).click();
      await page.getByText("Free times copied").waitFor();

      const text = await page.evaluate(() => navigator.clipboard.readText());
      // A new user's empty calendar: the next five weekdays, today only while
      // an hour of 08:00–18:00 is left, then whole working days.
      const lines = text.split("\n");
      assert.equal(lines.at(-1), `Times in ${ZONE}`);
      const days = lines.slice(0, -1);
      assert.deepEqual(
        days.map((line) => line.split(": ")[0]),
        nextWeekdays(new Date(), 5),
        text,
      );
      for (const [index, line] of days.entries())
        assert.match(
          line,
          index === 0
            ? /: \d{1,2}:\d{2}( [AP]M)?–(6:00 PM|18:00)$/
            : /: (8:00 AM–6:00 PM|08:00–18:00)$/,
          line,
        );

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      assert.equal(overflow, false, "no sideways scroll");
      await page.screenshot({
        path: `${RESULTS_DIR}calendar-copy-free-times-${name}.png`,
      });
      assert.deepEqual(errors, []);
    });
  });
}
