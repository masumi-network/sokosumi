import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";

import { resolveBaseUrl } from "./base-url.ts";

// Verifies the third-party Coworker credit safety Variant A surfaces against a
// prepared preview fixture (TaskSpendApprovalBar, TaskPaymentDisputeStrip, and
// TaskCoworkerSafetyPreview). Core has no test-only route to mint a third-party
// coworker spend approval or Masumi payment claim, so this spec runs only when
// its fixture env vars are supplied and is skipped otherwise:
//   E2E_COWORKER_SAFETY_STORAGE_STATE       Playwright storage state of the
//                                           disposable test user on the preview.
//   E2E_COWORKER_SAFETY_APPROVAL_TASK_ID    Task ID with a pending
//                                           TaskSpendApproval (optional if
//                                           DISPUTE_TASK_ID is set).
//   E2E_COWORKER_SAFETY_DISPUTE_TASK_ID     Task ID with an OPEN_WINDOW Masumi
//                                           TaskPaymentClaim (optional).
//   E2E_COWORKER_SAFETY_COWORKER_NAME       Third-party coworker display name
//                                           to pick in Task Composer (optional).
//   E2E_COWORKER_SAFETY_MUTATE              Set to "1" to actually click Deny /
//                                           Submit dispute (read-only dialog
//                                           verification by default so one
//                                           fixture can run across all 3 sizes).
const STORAGE_STATE = process.env.E2E_COWORKER_SAFETY_STORAGE_STATE;
const APPROVAL_TASK_ID = process.env.E2E_COWORKER_SAFETY_APPROVAL_TASK_ID;
const DISPUTE_TASK_ID = process.env.E2E_COWORKER_SAFETY_DISPUTE_TASK_ID;
const COWORKER_NAME = process.env.E2E_COWORKER_SAFETY_COWORKER_NAME;
const MUTATE = process.env.E2E_COWORKER_SAFETY_MUTATE === "1";

const SKIP =
  STORAGE_STATE && (APPROVAL_TASK_ID || DISPUTE_TASK_ID || COWORKER_NAME)
    ? false
    : "needs E2E_COWORKER_SAFETY_STORAGE_STATE and at least one fixture target";
if (SKIP) process.stderr.write(`${SKIP}\n`);
const RESULTS_DIR = new URL("./results/", import.meta.url).pathname;

const PROJECTS = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

let browser: Browser | undefined;
let baseUrl = "";

beforeAll(async () => {
  if (SKIP) return;
  baseUrl = resolveBaseUrl(process.env);
  assert.match(
    new URL(baseUrl).hostname,
    /^(?:localhost|127\.0\.0\.1)$|\.preview\.sokosumi\.com$/,
    "run this spec only against localhost or an isolated PR preview",
  );
  mkdirSync(RESULTS_DIR, { recursive: true });
  browser = await chromium.launch();
});

afterAll(() => browser?.close());

for (const { name, ...viewport } of PROJECTS) {
  describe(name, () => {
    test("renders Task spend approval bar, Masumi dispute strip, and third-party composer preview without overflow or page errors", {
      skip: Boolean(SKIP),
    }, async () => {
      assert.ok(browser && STORAGE_STATE);
      const context = await browser.newContext({
        viewport,
        storageState: STORAGE_STATE,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const assertNoHorizontalOverflow = async (label: string) => {
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        );
        assert.equal(overflow, false, `${name} ${label}: horizontal overflow`);
      };
      const shot = (step: string) =>
        page.screenshot({
          path: `${RESULTS_DIR}coworker-credit-safety-${name}-${step}.png`,
        });

      try {
        if (APPROVAL_TASK_ID) {
          await page.goto(`${baseUrl}/tasks/${APPROVAL_TASK_ID}`);
          const bar = page.getByRole("region", {
            name: "Coworker spend approval",
          });
          await bar.waitFor();
          await assertNoHorizontalOverflow("approval-bar");
          await shot("1-spend-approval");

          const moreButton = bar.getByRole("button", {
            name: "More approval options",
          });
          if (await moreButton.isVisible()) {
            await moreButton.click();
            const raiseCap = page.getByRole("button", {
              name: "Raise daily cap…",
            });
            if (await raiseCap.isVisible()) {
              await raiseCap.click();
              const dialog = page.getByRole("dialog");
              await dialog.waitFor();
              await shot("2-raise-cap-dialog");
              await dialog.getByRole("button", { name: "Cancel" }).click();
            }
          }
        }

        if (DISPUTE_TASK_ID) {
          await page.goto(`${baseUrl}/tasks/${DISPUTE_TASK_ID}`);
          const strip = page.getByRole("region", {
            name: "Masumi payment dispute window",
          });
          await strip.waitFor();
          await assertNoHorizontalOverflow("dispute-strip");
          await shot("3-dispute-strip");

          const disputeButton = strip
            .getByRole("button", { name: "Request dispute" })
            .first();
          if (await disputeButton.isVisible()) {
            await disputeButton.click();
            const dialog = page.getByRole("dialog", {
              name: "Request a Masumi dispute",
            });
            await dialog.waitFor();
            const reasonBox = dialog.getByLabel("Reason (optional)");
            assert.equal(
              await reasonBox.getAttribute("maxlength"),
              "500",
              "dispute reason maxLength should match Core schema (500)",
            );
            await shot("4-dispute-dialog");
            if (MUTATE && name === "desktop") {
              await reasonBox.fill("Automated preview dispute check");
              await dialog
                .getByRole("button", { name: "Submit dispute" })
                .click();
              await strip
                .getByText(/Dispute requested/i)
                .first()
                .waitFor();
            } else {
              await dialog.getByRole("button", { name: "Cancel" }).click();
            }
          }
        }

        if (COWORKER_NAME) {
          await page.goto(`${baseUrl}/tasks`);
          const newTaskButton = page.getByRole("button", {
            name: /New task/i,
          });
          await newTaskButton.first().click();
          await page.getByText(COWORKER_NAME, { exact: false }).first().click();
          const preview = page.getByRole("region", {
            name: "Third-party Coworker safety",
          });
          await preview.waitFor();
          const autoApprove = preview.getByRole("checkbox", {
            name: "Auto-approve charges within this Task cap",
          });
          const capField = preview.getByLabel("Task credit cap");
          await capField.fill("");
          assert.equal(await autoApprove.isDisabled(), true);
          await capField.fill("15");
          assert.equal(await autoApprove.isDisabled(), false);
          await assertNoHorizontalOverflow("composer-safety");
          await shot("5-composer-safety");
        }

        assert.deepEqual(errors, [], `${name}: unexpected page errors`);
      } finally {
        await context.close();
      }
    });
  });
}
