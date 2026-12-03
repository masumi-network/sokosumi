import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DETECTED_TIME_FORMAT_COOKIE_NAME,
  TIME_FORMAT_COOKIE_NAME,
} from "@/i18n/time-format";
import { TIME_ZONE_COOKIE_NAME } from "@/i18n/time-zone";

const refresh = vi.hoisted(() => vi.fn());
const usePathname = vi.hoisted(() => vi.fn<() => string | null>(() => "/chat"));
const getDefaultTimezone = vi.hoisted(() => vi.fn(() => "Europe/Berlin"));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => usePathname(),
}));

vi.mock("@/lib/schedules/timezones", () => ({
  getDefaultTimezone: () => getDefaultTimezone(),
}));

import { useBrowserTimeSync } from "./use-browser-time-sync";

function stubBrowserHourCycle(
  hourCycle: Intl.ResolvedDateTimeFormatOptions["hourCycle"],
) {
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(
    function (this: Intl.DateTimeFormat) {
      return { ...resolvedOptions.call(this), hourCycle };
    },
  );
}

function clearTimeCookies() {
  document.cookie = `${TIME_ZONE_COOKIE_NAME}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  document.cookie = `${DETECTED_TIME_FORMAT_COOKIE_NAME}=; path=/; max-age=0`;
  document.cookie = `${TIME_FORMAT_COOKIE_NAME}=; path=/; max-age=0`;
}

describe("useBrowserTimeSync", () => {
  beforeEach(() => {
    refresh.mockClear();
    usePathname.mockReturnValue("/chat");
    getDefaultTimezone.mockReturnValue("Europe/Berlin");
    stubBrowserHourCycle("h23");
    clearTimeCookies();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, "cookie");
    clearTimeCookies();
  });

  it("writes both cookies and refreshes once on a first visit to an app route", async () => {
    renderHook(() => useBrowserTimeSync("UTC"));

    await waitFor(() => {
      expect(document.cookie).toContain(`${TIME_ZONE_COOKIE_NAME}=`);
      expect(document.cookie).toContain(
        `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
      );
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    "/signin",
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/oauth/consent",
    "/auth/callback",
  ])(
    "writes both cookies without calling router.refresh() on auth route %s",
    async (pathname) => {
      usePathname.mockReturnValue(pathname);

      renderHook(() => useBrowserTimeSync("UTC"));

      await waitFor(() => {
        expect(document.cookie).toContain(`${TIME_ZONE_COOKIE_NAME}=`);
        expect(document.cookie).toContain(
          `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
        );
      });
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  it("refreshes once if a soft navigation leaves an auth route while still stale", async () => {
    usePathname.mockReturnValue("/signin");
    getDefaultTimezone.mockReturnValue("UTC");

    const { rerender } = renderHook(
      ({ renderedTimeZone }) => useBrowserTimeSync(renderedTimeZone),
      { initialProps: { renderedTimeZone: "UTC" } },
    );

    await waitFor(() => {
      expect(document.cookie).toContain(
        `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
      );
    });
    expect(refresh).not.toHaveBeenCalled();

    usePathname.mockReturnValue("/chat");
    rerender({ renderedTimeZone: "UTC" });

    await waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it("writes the detected format without refreshing when an explicit preference outranks Auto and zone matches", async () => {
    document.cookie = `${TIME_FORMAT_COOKIE_NAME}=12h; path=/`;

    renderHook(() => useBrowserTimeSync("Europe/Berlin"));

    await waitFor(() => {
      expect(document.cookie).toContain(
        `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
      );
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes when the timezone cookie is already set but renderedTimeZone still differs", async () => {
    document.cookie = `${TIME_ZONE_COOKIE_NAME}=Europe%2FBerlin; path=/`;
    document.cookie = `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h; path=/`;

    renderHook(() => useBrowserTimeSync("UTC"));

    await waitFor(() => {
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it("re-runs when renderedTimeZone changes to a mismatched value", async () => {
    document.cookie = `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h; path=/`;

    const { rerender } = renderHook(
      ({ renderedTimeZone }) => useBrowserTimeSync(renderedTimeZone),
      { initialProps: { renderedTimeZone: "Europe/Berlin" } },
    );

    expect(refresh).not.toHaveBeenCalled();

    rerender({ renderedTimeZone: "America/New_York" });

    await waitFor(() => {
      expect(document.cookie).toContain(`${TIME_ZONE_COOKIE_NAME}=`);
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it("skips refresh when cookie writes do not stick", async () => {
    const setter = vi.fn();
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => "",
      set: setter,
    });

    renderHook(() => useBrowserTimeSync("UTC"));

    await waitFor(() => {
      expect(setter).toHaveBeenCalled();
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("does nothing when timezone and detected time format already match", async () => {
    document.cookie = `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h; path=/`;

    renderHook(() => useBrowserTimeSync("Europe/Berlin"));

    await waitFor(() => {
      expect(Intl.DateTimeFormat.prototype.resolvedOptions).toHaveBeenCalled();
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(`${TIME_ZONE_COOKIE_NAME}=`);
  });
});
