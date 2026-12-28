import { expect, type Page } from "@playwright/test";

import {
  collectPageErrors,
  coreUrl,
  expectNoSidewaysScroll,
  test,
  touchBelowDesktop,
} from "./fixtures.ts";
import { rejectNonEssentialCookies } from "./sign-up.ts";

// A user's Gone quiet list, end to end: add two contacts, give one an
// interaction 90 days old and the other one 5 days old, open "1 gone quiet"
// beside the count, plan a follow-up next week from the row, Undo it, plan it
// again, and find it in the Calendar's agenda. No screen logs a past
// interaction, so the spec creates an API key in Developer settings and logs
// both through Core's public `/v1/contacts/{id}/interactions`.
const QUIET = "Mira Quietperson";
const RECENT = "Lena Recentperson";
/** The row's planned date, "Follow-up Nov 30"; not the toast's sentence. */
const PLANNED = /^Follow-up [A-Z][a-z]{2} \d{1,2}$/;

test.use(touchBelowDesktop);

async function addContact(page: Page, name: string) {
  await page
    .getByRole("button", { name: /^Add (someone|contact)$/ })
    .filter({ visible: true })
    .click();
  const add = page.getByRole("dialog", { name: "Add contact" });
  await add.getByLabel("Name").fill(name);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(page.getByRole("dialog", { name })).toBeVisible();
  const id = new URL(page.url()).searchParams.get("contact");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name })).toBeHidden();
  expect(id, `no contact id for ${name}`).toBeTruthy();
  return id!;
}

test("a user plans a follow-up with someone who went quiet", async ({
  signedInPage: page,
  baseURL,
}) => {
  const core = coreUrl(baseURL);
  const errors = collectPageErrors(page);

  await page.goto("/contacts");
  await rejectNonEssentialCookies(page);
  await expect(page.getByRole("button", { name: "Add someone" })).toBeVisible();
  const quietId = await addContact(page, QUIET);
  const recentId = await addContact(page, RECENT);

  await page.goto("/developer/api-keys");
  await expect(
    page.getByText("Create your first API key to get started."),
  ).toBeVisible();
  // Wait for client hydration so clicking Create opens the dialog reliably.
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: "Create" }).click();
  await page
    .getByRole("dialog", { name: "Create new API key" })
    .getByRole("textbox", { name: "Name" })
    .fill("e2e gone quiet");
  await page.getByRole("button", { name: "Create API key" }).click();
  const created = page.getByRole("dialog", { name: "New API key created" });
  // The key is the dialog's one button that is neither Done nor Close.
  const key = (
    await created
      .getByRole("button")
      .filter({ hasNotText: /^(Done|Close)$/ })
      .innerText()
  ).trim();
  expect(key, "no API key shown").toBeTruthy();
  await created.getByRole("button", { name: "Done" }).click();
  for (const [id, days] of [
    [quietId, 90],
    [recentId, 5],
  ] as const) {
    // Native fetch, not page.request: Playwright's DEBUG=pw:api prints
    // request headers. No redirects, so the key goes only to the paired Core.
    const response = await fetch(
      new URL(`/v1/contacts/${id}/interactions`, core).href,
      {
        method: "POST",
        redirect: "manual",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          occurredAt: new Date(Date.now() - days * 86_400_000).toISOString(),
          channel: "EMAIL",
          direction: "BOTH",
          summary: "E2E test interaction",
        }),
      },
    );
    expect(response.status, `interaction POST failed`).toBe(201);
  }

  await page.goto("/contacts");
  await expect(
    page.getByRole("radio", { name: /Gone quiet/ }),
    "Gone quiet is a tab",
  ).toHaveCount(0);
  await page.getByRole("button", { name: "1 gone quiet" }).click();
  const heading = page.getByRole("heading", { name: "Gone quiet" });
  await expect(heading).toBeVisible();
  await expect(
    heading,
    "focus did not land on the Gone quiet heading",
  ).toBeFocused();
  await expect(page.getByText(/Last talked 3 months ago/)).toBeVisible();
  await expect(
    page.getByText(RECENT),
    "a recent contact went quiet",
  ).toHaveCount(0);

  // Its name is its visible words (short on phones), then who.
  const followUp = page.getByRole("button", {
    name: new RegExp(`^(Follow up next week|Next week) for ${QUIET}$`),
  });
  await followUp.click();
  await expect(page.getByText(PLANNED)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(followUp).toBeVisible();
  // Calendar reads from Core: open it only once Core has this save. The
  // first save's toast can still show the same words, so wait for the
  // save itself.
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      response.url().includes("/v1/contacts/") &&
      response.ok(),
  );
  await followUp.click();
  await saved;
  await expect(page.getByText(PLANNED)).toBeVisible();

  // A Calendar URL without a zone gets one written after load, which can
  // render the page again and close an open Show: name the zone up front.
  const zone = await page.evaluate(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  await page.goto(`/calendar?timezone=${encodeURIComponent(zone)}`);
  // Follow-ups is opt-in under Show. The Agenda radio is phone-only (phones
  // open on it); above phone width, Agenda is a switch inside Show.
  const followUps = page.getByRole("switch", { name: /Follow-ups/ });
  // A click before hydration is lost: click until Show is open.
  await expect(async () => {
    if (!(await followUps.isVisible()))
      await page
        .getByRole("button", { name: "Show", exact: true })
        .click({ timeout: 1000 });
    await expect(followUps).toBeVisible({ timeout: 1000 });
  }).toPass();
  await followUps.click();
  const agendaRadio = page.getByRole("radio", { name: "Agenda" });
  if (await agendaRadio.isVisible()) {
    await agendaRadio.check();
  } else {
    await page.getByRole("switch", { name: "Agenda" }).click();
  }
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: `all day ${QUIET}` }),
  ).toBeVisible();

  await expectNoSidewaysScroll(page);
  expect(errors).toEqual([]);
});
