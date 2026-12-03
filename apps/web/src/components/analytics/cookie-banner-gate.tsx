import { cookies } from "next/headers";

import { CookieBanner } from "@/components/analytics/cookie-banner";
import { CONSENT_COOKIE, parseConsent } from "@/lib/analytics/consent";

/**
 * Decides banner visibility on the server from the consent cookie, so a new
 * visitor gets the banner in the first HTML and a returning one gets none.
 * The banner stays mounted either way so "Cookie settings" can reopen it.
 */
export async function CookieBannerGate() {
  const consent = parseConsent((await cookies()).get(CONSENT_COOKIE)?.value);
  return <CookieBanner initialVisible={consent === null} />;
}
