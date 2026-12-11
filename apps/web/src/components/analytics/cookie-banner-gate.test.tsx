import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CookieBannerGate } from "@/components/analytics/cookie-banner-gate";
import { CONSENT_COOKIE, CONSENT_VERSION } from "@/lib/analytics/consent";

const consentCookie = vi.hoisted(() => ({
  value: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "sokosumi_consent" && consentCookie.value !== undefined
        ? { name, value: consentCookie.value }
        : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/signin",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

/** The HTML the server sends before any client JavaScript runs. */
async function firstHtml() {
  return renderToString(await CookieBannerGate());
}

describe("CookieBannerGate", () => {
  afterEach(() => {
    consentCookie.value = undefined;
  });

  it("puts the banner in the first HTML for a visitor who has not decided", async () => {
    expect(CONSENT_COOKIE).toBe("sokosumi_consent");
    expect(await firstHtml()).toContain('role="dialog"');
  });

  it("sends no banner markup to a visitor who already decided", async () => {
    consentCookie.value = JSON.stringify({
      necessary: true,
      analytics: false,
      marketing: false,
      ts: 1,
      v: CONSENT_VERSION,
    });
    expect(await firstHtml()).not.toContain('role="dialog"');
  });

  it("still asks when the stored decision is from an older schema", async () => {
    consentCookie.value = JSON.stringify({
      necessary: true,
      analytics: true,
      marketing: true,
      ts: 1,
      v: CONSENT_VERSION - 1,
    });
    expect(await firstHtml()).toContain('role="dialog"');
  });
});
