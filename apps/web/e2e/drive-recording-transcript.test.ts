import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";
import { createMailbox } from "./mailbox.ts";
import { openSignUp, waitForSetup } from "./sign-up.ts";

// A new user turns a recording in Files into a transcript: upload an invented
// spoken memo (macOS `say`, no real voice) as Chrome on macOS reports .m4a,
// open it and pick Transcribe. The viewer says where the transcript was saved
// and opens it. Transcribing again links to the one already there. Each size
// signs up its own mail.tm inbox.
const BASE_URL = resolveBaseUrl(process.env);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;
const RECORDING = readFileSync(
  new URL("./fixtures/kickoff-call.m4a", import.meta.url),
);

const PROJECTS = [
  { name: "phone", width: 375, height: 812, isMobile: true },
  { name: "tablet", width: 768, height: 1024, isMobile: true },
  { name: "desktop", width: 1440, height: 900, isMobile: false },
];

async function shot(page: Page, size: string, step: string) {
  await page.screenshot({
    path: `${RESULTS_DIR}recording-transcript-${size}-${step}.png`,
  });
}

let browser: Browser;
beforeAll(async () => {
  mkdirSync(RESULTS_DIR, { recursive: true });
  console.log(`E2E_BASE_URL=${BASE_URL}`);
  browser = await chromium.launch();
});
afterAll(() => browser.close());

for (const { name: size, isMobile, ...viewport } of PROJECTS) {
  describe(size, () => {
    test("a new user transcribes a recording in Files", async () => {
      const context = await browser.newContext({
        viewport,
        isMobile,
        hasTouch: isMobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));

      const mailbox = await createMailbox();
      await openSignUp(page, BASE_URL);
      await page.getByLabel("Email").fill(mailbox.address);
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByLabel("First name").fill("E2E");
      await page.getByLabel("Last name").fill("Tester");
      await page
        .getByLabel("Code from the email")
        .fill(await mailbox.nextCode());
      await page.getByRole("button", { name: "Register" }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("link", { name: "Later" }).click();
      await waitForSetup(page, BASE_URL);

      await page.goto(`${BASE_URL}/drive?view=workspace`);
      await page
        .getByRole("tab", { name: "Workspace", selected: true })
        .waitFor();
      await page
        .locator('input[type="file"]:not([webkitdirectory])')
        .first()
        .setInputFiles({
          name: "Kickoff call.m4a",
          // What Chrome on macOS reports for .m4a.
          mimeType: "audio/x-m4a",
          buffer: RECORDING,
        });
      await page.getByRole("link", { name: "Kickoff call.m4a" }).click();
      const viewer = page.getByTestId("drive-file-viewer");
      const transcribe = viewer.getByRole("button", { name: "Transcribe" });
      await shot(page, size, "1-recording");
      await transcribe.click();
      const text = viewer.getByRole("region", { name: "Transcript text" });
      await text.getByText(/Instagram/).waitFor({ timeout: 90_000 });
      await shot(page, size, "2-saved");

      // Reopened, the recording shows its transcript without a new run.
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: "Kickoff call.m4a" }).click();
      await text.getByText(/Instagram/).waitFor();
      assert.equal(
        await viewer.getByRole("button", { name: "Transcribe" }).count(),
        0,
      );
      // Nothing in the viewer or the transcript panel scrolls sideways.
      const sideways = await viewer.evaluate((root) =>
        [
          document.documentElement,
          root,
          ...root.querySelectorAll(
            "[data-testid=drive-recording-transcript] *",
          ),
        ]
          // Truncated text clips on purpose; anything else that is wider
          // than its box sticks out or scrolls.
          .filter(
            (el) =>
              el.scrollWidth - el.clientWidth > 1 &&
              !["hidden", "clip"].includes(getComputedStyle(el).overflowX),
          )
          .map((el) => el.getAttribute("data-testid") ?? el.tagName),
      );
      assert.deepEqual(sideways, [], `scrolls sideways: ${sideways}`);
      await viewer.getByRole("link", { name: "Open in Files" }).click();
      await page.waitForURL(/\/drive\/files\//);
      await page
        .getByText(/Instagram/)
        .first()
        .waitFor();
      await shot(page, size, "3-transcript");

      assert.deepEqual(errors, []);
      await context.close();
    });
  });
}
