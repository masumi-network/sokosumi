import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CookieBanner } from "@/components/analytics/cookie-banner";
import { CONSENT_COOKIE } from "@/lib/analytics/consent";

const pathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: pathname }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { product: string }) =>
    values ? `${key}:${values.product}` : key,
}));

function clearConsentCookie() {
  // happy-dom keeps a Max-Age=0 cookie (as `name=`) until the clock ticks; a past Expires drops it at once.
  document.cookie = `${CONSENT_COOKIE}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/`;
}

describe("CookieBanner mobile", () => {
  beforeEach(() => {
    pathname.mockReturnValue("/signin");
    clearConsentCookie();
    vi.stubGlobal("innerWidth", 390);
  });

  it.each(["/n/weekly/embed", "/n/weekly/embed/"])(
    "keeps signup embeds free of the global cookie banner: %s",
    (path) => {
      pathname.mockReturnValue(path);
      render(<CookieBanner />);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(document.cookie).not.toContain(CONSENT_COOKIE);
    },
  );

  it.each(["/n/weekly", "/n/weekly/archive", "/n/weekly/embed/child"])(
    "preserves the cookie banner on other newsletter routes: %s",
    async (path) => {
      pathname.mockReturnValue(path);
      render(<CookieBanner />);
      expect(
        await screen.findByRole("dialog", { name: "title" }),
      ).toBeVisible();
    },
  );

  afterEach(() => {
    clearConsentCookie();
    vi.unstubAllGlobals();
  });

  it("names the product the person is signing in to", async () => {
    render(<CookieBanner />);
    expect(await screen.findByText(/body:Sokosumi/)).toBeVisible();
    clearConsentCookie();

    window.history.replaceState(
      null,
      "",
      `/signup?client_id=cmo&redirect_uri=${encodeURIComponent(
        "https://app.cmo.xyz/api/auth/callback/sokosumi",
      )}&exp=1&sig=abc`,
    );
    try {
      render(<CookieBanner />);
      expect(await screen.findByText(/body:CMO\.XYZ/)).toBeVisible();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("opens full-bleed at the bottom with left 0", async () => {
    render(<CookieBanner />);

    const dialog = await screen.findByRole("dialog", { name: "title" });
    await waitFor(() => {
      expect(dialog).toHaveStyle({ left: "0px" });
    });
    expect(screen.getByRole("button", { name: "acceptAll" })).toBeVisible();
    expect(screen.getByRole("button", { name: "rejectAll" })).toBeVisible();
    expect(screen.getByRole("button", { name: "manage" })).toBeVisible();
  });

  it("keeps the collapsed banner to its title and policy link below lg", async () => {
    // Below lg the auth aside is hidden, so a full-width body paragraph
    // outsized the form copy and became the mobile LCP element.
    render(<CookieBanner initialVisible />);

    const body = screen.getByText(/body:Sokosumi/);
    expect(body).toHaveClass("hidden", "lg:inline");
    expect(screen.getByRole("link", { name: "policyLink" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "manage" }));
    expect(screen.getByText(/body:Sokosumi/)).not.toHaveClass("hidden");
  });

  it("expands preferences then reject hides the banner", async () => {
    render(<CookieBanner />);

    fireEvent.click(await screen.findByRole("button", { name: "manage" }));
    expect(screen.getByText("analyticsTitle")).toBeVisible();
    expect(screen.getByText("marketingTitle")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "rejectAll" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.cookie).toContain(CONSENT_COOKIE);
  });
});
