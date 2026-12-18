import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CookieBanner,
  openConsentPreferences,
} from "@/components/analytics/cookie-banner";
import {
  CONSENT_COOKIE,
  readConsent,
  writeConsent,
} from "@/lib/analytics/consent";

const pathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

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
    window.history.replaceState(null, "", "/");
    vi.stubGlobal("innerWidth", 390);
  });

  afterEach(() => {
    clearConsentCookie();
    window.history.replaceState(null, "", "/");
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

  it("names the product the person is signing in to", async () => {
    const first = render(<CookieBanner />);
    expect(await screen.findByText(/body:Sokosumi/)).toBeVisible();
    first.unmount();

    window.history.replaceState(
      null,
      "",
      `/signup?client_id=cmo&redirect_uri=${encodeURIComponent(
        "https://app.cmo.xyz/api/auth/callback/sokosumi",
      )}&exp=1&sig=abc`,
    );
    render(<CookieBanner />);
    expect(await screen.findByText(/body:CMO\.XYZ/)).toBeVisible();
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

  it("opens when no consent cookie is stored, stays closed when consent exists, saves choices, and reopens on event", () => {
    const { unmount } = render(<CookieBanner />);

    expect(screen.getByRole("dialog", { name: "title" })).toBeVisible();
    expect(screen.getByText(/body:Sokosumi/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "manage" }));
    expect(screen.getByText("analyticsTitle")).toBeVisible();
    expect(screen.getByText("marketingTitle")).toBeVisible();

    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[1]!);
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(readConsent()).toMatchObject({ analytics: true, marketing: false });

    act(() => {
      openConsentPreferences();
    });
    expect(screen.getByRole("dialog", { name: "title" })).toBeVisible();
    const reopenedCheckboxes =
      screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(reopenedCheckboxes[1]?.checked).toBe(true);
    expect(reopenedCheckboxes[2]?.checked).toBe(false);

    unmount();
    act(() => {
      openConsentPreferences();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // A returning visitor with a valid stored consent cookie does not see the banner.
    writeConsent({ analytics: false, marketing: false });
    render(<CookieBanner />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("aligns to the desktop sidebar gap via ResizeObserver, resets on narrow resize, and disconnects on unmount", () => {
    let gapWidth = 224;
    const gap = document.createElement("div");
    gap.setAttribute("data-slot", "sidebar-gap");
    vi.spyOn(gap, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, gapWidth, 800),
    );
    document.body.appendChild(gap);
    vi.stubGlobal("innerWidth", 1280);

    const observers: Array<{
      observe: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      fire: () => void;
    }> = [];

    class FakeResizeObserver {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
      constructor(private readonly cb: ResizeObserverCallback) {
        observers.push({
          observe: this.observe,
          disconnect: this.disconnect,
          fire: () => this.cb([], this),
        });
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const { unmount } = render(<CookieBanner initialVisible />);
    const dialog = screen.getByRole("dialog", { name: "title" });
    expect(dialog).toHaveStyle({ left: "224px" });
    expect(observers).toHaveLength(1);
    expect(observers[0]?.observe).toHaveBeenCalledWith(gap);

    gapWidth = 64;
    act(() => {
      observers[0]?.fire();
    });
    expect(dialog).toHaveStyle({ left: "64px" });

    vi.stubGlobal("innerWidth", 500);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(dialog).toHaveStyle({ left: "0px" });

    unmount();
    expect(observers[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it("re-measures when navigating between no-sidebar and sidebar routes and respects reduced motion", async () => {
    vi.stubGlobal("innerWidth", 1280);
    pathname.mockReturnValue("/signin");

    const { rerender } = render(<CookieBanner initialVisible />);
    const dialog = screen.getByRole("dialog", { name: "title" });
    expect(dialog).toHaveStyle({ left: "0px" });
    expect(dialog).toHaveClass("motion-reduce:transition-none");

    const gap = document.createElement("div");
    gap.setAttribute("data-slot", "sidebar-gap");
    vi.spyOn(gap, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 240, 800),
    );
    document.body.appendChild(gap);
    pathname.mockReturnValue("/tasks");
    rerender(<CookieBanner initialVisible />);

    await waitFor(() => {
      expect(dialog).toHaveStyle({ left: "240px" });
    });

    gap.remove();
    pathname.mockReturnValue("/signin");
    rerender(<CookieBanner initialVisible />);

    await waitFor(() => {
      expect(dialog).toHaveStyle({ left: "0px" });
    });
  });
});
