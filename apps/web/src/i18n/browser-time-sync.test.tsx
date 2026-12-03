import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DETECTED_TIME_FORMAT_COOKIE_NAME } from "@/i18n/time-format";
import { TIME_ZONE_COOKIE_NAME } from "@/i18n/time-zone";

const refresh = vi.hoisted(() => vi.fn());
const usePathname = vi.hoisted(() => vi.fn<() => string | null>(() => "/chat"));
const useTimeZone = vi.hoisted(() => vi.fn(() => "UTC"));
const getDefaultTimezone = vi.hoisted(() => vi.fn(() => "Europe/Berlin"));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => usePathname(),
}));

vi.mock("next-intl", () => ({
  useTimeZone: () => useTimeZone(),
}));

vi.mock("@/lib/schedules/timezones", () => ({
  getDefaultTimezone: () => getDefaultTimezone(),
}));

import { BrowserTimeSync } from "@/i18n/browser-time-sync";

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
}

describe("BrowserTimeSync", () => {
  beforeEach(() => {
    refresh.mockClear();
    usePathname.mockReturnValue("/chat");
    useTimeZone.mockReturnValue("UTC");
    getDefaultTimezone.mockReturnValue("Europe/Berlin");
    stubBrowserHourCycle("h23");
    clearTimeCookies();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearTimeCookies();
  });

  it("writes both cookies and coalesces into one refresh on signed-in routes", async () => {
    render(<BrowserTimeSync />);

    await waitFor(() => {
      expect(document.cookie).toContain(`${TIME_ZONE_COOKIE_NAME}=`);
      expect(document.cookie).toContain(
        `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
      );
      expect(refresh).toHaveBeenCalledTimes(1);
    });
  });

  it("writes both cookies without refreshing on /signin", async () => {
    usePathname.mockReturnValue("/signin");

    render(<BrowserTimeSync />);

    await waitFor(() => {
      expect(document.cookie).toContain(`${TIME_ZONE_COOKIE_NAME}=`);
      expect(document.cookie).toContain(
        `${DETECTED_TIME_FORMAT_COOKIE_NAME}=24h`,
      );
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
