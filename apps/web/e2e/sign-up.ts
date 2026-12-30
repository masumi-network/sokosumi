import { type Page, errors as playwrightErrors } from "playwright";

import { CONSENT_COOKIE, parseConsent } from "../src/lib/analytics/consent.ts";

// A fresh visitor's banner can cover the form on phone.
export async function rejectNonEssentialCookies(page: Page) {
  const cookies = await page.context().cookies(page.url());
  if (
    cookies.some(
      ({ name, value }) => name === CONSENT_COOKIE && parseConsent(value),
    )
  )
    return;
  const reject = page.getByRole("button", { name: "Reject non-essential" });
  try {
    await reject.waitFor({ state: "visible", timeout: 3_000 });
  } catch (error) {
    if (error instanceof playwrightErrors.TimeoutError) return;
    throw error;
  }
  await reject.click();
  await reject.waitFor({ state: "hidden" });
}
