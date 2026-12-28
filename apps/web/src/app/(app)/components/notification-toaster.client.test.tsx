import { act, render, screen, waitFor } from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const pathname = vi.hoisted(() => ({ current: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current }));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light" }),
}));

import { CoreNetworkProvider } from "@/contexts/core-network-context";
import { NOTIFICATION_TOASTER_ID } from "@/lib/constants/notification-toaster";
import { APP_PREPROD_STRIP_STYLE } from "./app-shell-safe-area";
import { NotificationToaster } from "./notification-toaster.client";

vi.mock("./app-shell-safe-area", () => ({
  APP_PREPROD_STRIP_STYLE: { "--app-strip-height": "3rem" },
}));

describe("NotificationToaster", () => {
  afterEach(() => {
    pathname.current = "/";
    act(() => {
      toast.dismiss();
    });
  });

  it("names its landmark apart from the root toaster and keeps the 76px Mainnet top offset", async () => {
    const { container } = render(
      <>
        <Toaster />
        <NotificationToaster />
      </>,
    );
    act(() => {
      toast("Mainnet ping", { toasterId: NOTIFICATION_TOASTER_ID });
    });

    const names = screen
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-label"));
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    expect(names.some((name) => name?.startsWith("toastRegion"))).toBe(true);

    await waitFor(() => {
      const list = container.querySelector(
        "ol[data-sonner-toaster]",
      ) as HTMLElement | null;
      expect(list).not.toBeNull();
      expect(list?.style.getPropertyValue("--offset-top")).toBe("76px");
      expect(list?.style.getPropertyValue("--app-strip-height")).toBe("");
    });
  });

  it("clears --app-strip-height on Preprod", async () => {
    const { container } = render(
      <CoreNetworkProvider network="preprod">
        <NotificationToaster />
      </CoreNetworkProvider>,
    );
    act(() => {
      toast("Preprod ping", { toasterId: NOTIFICATION_TOASTER_ID });
    });

    await waitFor(() => {
      const list = container.querySelector(
        "ol[data-sonner-toaster]",
      ) as HTMLElement | null;
      expect(list).not.toBeNull();
      expect(list?.style.getPropertyValue("--offset-top")).toBe(
        "calc(76px + var(--app-strip-height, 0px))",
      );
      expect(list?.style.getPropertyValue("--app-strip-height")).toBe(
        APP_PREPROD_STRIP_STYLE[
          "--app-strip-height" as keyof typeof APP_PREPROD_STRIP_STYLE
        ],
      );
    });
  });

  it("moves to the bottom on a mail thread, clear of its Done button", async () => {
    pathname.current = "/mailboxes/mb-1/threads/th-1";
    const { container } = render(<NotificationToaster />);
    act(() => {
      toast("Thread ping", { toasterId: NOTIFICATION_TOASTER_ID });
    });

    await waitFor(() => {
      expect(
        container.querySelector("ol[data-sonner-toaster]"),
      ).toHaveAttribute("data-y-position", "bottom");
    });
  });
});
