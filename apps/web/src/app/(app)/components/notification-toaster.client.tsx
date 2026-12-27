"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";

import { Toaster } from "@/components/ui/sonner";
import { useCoreNetwork } from "@/contexts/core-network-context";
import {
  APP_HEADER_HEIGHT_PX,
  NOTIFICATION_TOASTER_ID,
  TOAST_GAP_BELOW_HEADER_PX,
} from "@/lib/constants/notification-toaster";
import { PREPROD } from "@/lib/network/network-choice";
import { APP_PREPROD_STRIP_STYLE } from "./app-shell-safe-area";

export function NotificationToaster() {
  const t = useTranslations("Components.NotificationCenter");
  // A thread's Done and menu sit top right, where a toast that stays would be.
  const atBottom = /^\/mailboxes\/[^/]+\/threads\//.test(usePathname() ?? "");
  const isPreprod = useCoreNetwork() === PREPROD;
  const baseTopOffset = APP_HEADER_HEIGHT_PX + TOAST_GAP_BELOW_HEADER_PX;
  const topOffset = isPreprod
    ? `calc(${baseTopOffset}px + var(--app-strip-height, 0px))`
    : baseTopOffset;

  return (
    <Toaster
      id={NOTIFICATION_TOASTER_ID}
      // The root toaster keeps Sonner's "Notifications" label; two landmarks
      // with one name read as the same region twice.
      containerAriaLabel={t("toastRegion")}
      position={atBottom ? "bottom-right" : "top-right"}
      offset={
        atBottom
          ? { bottom: "var(--toast-bottom-offset, 24px)", right: 16 }
          : { top: topOffset, right: 16 }
      }
      mobileOffset={
        atBottom
          ? { bottom: "var(--toast-bottom-offset, 16px)", right: 16 }
          : { top: topOffset, right: 16 }
      }
      visibleToasts={5}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          ...(isPreprod ? APP_PREPROD_STRIP_STYLE : {}),
        } as React.CSSProperties
      }
      toastOptions={{
        duration: Infinity,
        classNames: {
          toast: "items-center gap-3",
          title: "w-full min-w-0",
          content: "min-w-0 flex-1",
          icon: "text-foreground",
          actionButton:
            // The toast ground follows the theme, so the action button has to
            // invert against it. --primary-foreground is the label that rides on
            // the accent fill, not the page inverse: this block now sets it to
            // near-black in dark mode, the same value as --background, so the
            // button and its label both disappeared at 1.00:1.
            //
            // The hover was a /90 fade of the fill. --secondary-hover is the
            // named hover step for this inverted surface, and it keeps the
            // label well clear of the floor: 13.58:1 light, 14.44:1 dark.
            "bg-foreground text-background hover:bg-secondary-hover h-8 rounded-md px-3 text-xs font-medium",
        },
      }}
    />
  );
}
