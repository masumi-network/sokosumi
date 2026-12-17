"use client";

import { useQuery } from "@tanstack/react-query";
import { BellRing, type LucideIcon, Share } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState, useSyncExternalStore } from "react";

import { NOTIFICATION_PREFERENCES_HREF } from "@/app/account/constants";
import {
  NotificationRequestRow,
  notificationRequestActionClassName,
} from "@/components/notifications/notification-request-row";
import { Button } from "@/components/ui/button";
import useIsClient from "@/hooks/use-is-client";
import {
  getPushRepairOutcome,
  getServerPushRepairOutcome,
  recordPushRepairOutcome,
  subscribePushRepairOutcome,
} from "@/lib/ably/push-repair-outcome.client";
import { getPushTeardownVersion } from "@/lib/ably/push-work-queue.client";
import { useSession } from "@/lib/auth/auth.client";
import {
  getBrowserNotificationPermission,
  getServerBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  subscribeBrowserNotificationPermissionStore,
} from "@/lib/utils/browser-notification";
import {
  isPushInstallable,
  isPushSupported,
  isServiceWorkerSupported,
} from "@/lib/utils/notification-service-worker";
import { getMyPreferencesQueryOptions } from "@/queries/preferences";

/**
 * The most this browser can do, which decides what the card offers.
 *
 * `push` links to the settings. `install` is an iPhone or iPad outside the
 * installed app, where WebKit gives Home Screen web apps push and a tab
 * nothing, so the way through is the install and not a permission. `in-app`
 * asks for the permission here, because the account page cannot subscribe
 * this browser and the permission still buys the banners the app renders
 * while a tab is open. `none` has no worker to render through, and ADR-0023
 * makes that registration the only renderer, so the card offers nothing
 * rather than a permission that would show no banner.
 */
type PrimerCapability = "push" | "install" | "in-app" | "none";

function readCapability(): PrimerCapability {
  if (isPushSupported()) {
    return "push";
  }

  if (isPushInstallable()) {
    return "install";
  }

  return isServiceWorkerSupported() ? "in-app" : "none";
}

/**
 * The browser's push service rejected the subscription, so retrying cannot
 * work. Matched on the message, not on `AbortError`, which Chromium also uses
 * for a network failure that a retry can fix. Ably wraps the cause, so the
 * chain is read.
 */
function isPushServiceError(error: unknown): boolean {
  for (let e = error, depth = 0; e instanceof Error && depth < 5; depth++) {
    if (/push service error/i.test(e.message)) {
      return true;
    }
    e = e.cause;
  }
  return false;
}

interface NotificationBrowserPermissionPrimerProps {
  variant?: "panel" | "page";
  /** Closes the surrounding panel, which navigation does not unmount. */
  onNavigate?: () => void;
}

export function NotificationBrowserPermissionPrimer({
  variant = "panel",
  onNavigate,
}: NotificationBrowserPermissionPrimerProps) {
  const t = useTranslations("Components.NotificationCenter");
  const isClient = useIsClient();
  const permission = useSyncExternalStore(
    subscribeBrowserNotificationPermissionStore,
    getBrowserNotificationPermission,
    getServerBrowserNotificationPermission,
  );
  const capability: PrimerCapability = isClient ? readCapability() : "none";
  const [isRequesting, setIsRequesting] = useState(false);
  // `period` counts the stays in each permission, so a press that settles
  // after the permission moved on cannot write into the new stay.
  const [restore, setRestore] = useState<{
    period: number;
    failure: "unavailable" | "retry" | null;
  }>({ period: 0, failure: null });
  const period = restore.period;
  const restoreFailure = restore.failure;
  // Adjusted during render, not in an effect: a failure belongs to one stay in
  // the granted state, so blocking and re-allowing notifications starts clean.
  const [seenPermission, setSeenPermission] = useState(permission);
  if (seenPermission !== permission) {
    setSeenPermission(permission);
    setRestore({ period: period + 1, failure: null });
  }

  const { data: session } = useSession();
  /**
   * What the app-open repair left this browser in. An external store rather
   * than a read of this browser here: the repair runs once per reader in the
   * notification provider, and a card that read the subscription for itself
   * would answer while that repair was still in flight and say push is off on
   * every browser it is about to fix.
   */
  const repairOutcome = useSyncExternalStore(
    subscribePushRepairOutcome,
    getPushRepairOutcome,
    getServerPushRepairOutcome,
  );
  const sessionUserId = session?.user.id;
  const { data: preferences } = useQuery({
    ...getMyPreferencesQueryOptions(sessionUserId),
    enabled: Boolean(sessionUserId) && repairOutcome === "quiet",
  });
  const pushWanted =
    preferences?.data.pushOptIn === true &&
    preferences.data.notificationPreferences.some(
      (cell) => cell.channel === "OS_BANNER" && cell.enabled,
    );

  /**
   * Subscribes this browser again, from wherever the reader met the card.
   *
   * The permission is already granted in the state this runs in, so there is
   * no prompt and no gesture to preserve: the one press is the whole of it.
   * The outcome is read again when it settles, so a repair that fails leaves
   * the card where it was rather than reporting a success it did not get.
   */
  const handleRestorePush = () => {
    if (isRequesting || !sessionUserId) {
      return;
    }

    const teardownVersion = getPushTeardownVersion();
    setIsRequesting(true);
    setRestore({ period, failure: null });
    // Loaded on the press that needs it. The Ably SDK stays off the app shell
    // for every reader whose browser is not quiet, the same boundary the
    // account page and the app-open repair keep.
    void import("@/lib/ably/push-activation.client")
      .then(({ activatePush }) => {
        if (getPushTeardownVersion() !== teardownVersion) {
          return false;
        }
        return activatePush(sessionUserId);
      })
      .catch((error: unknown) => {
        console.error("Failed to restore the push subscription", error);
        const failure = isPushServiceError(error) ? "unavailable" : "retry";
        setRestore((current) =>
          current.period === period ? { period, failure } : current,
        );
      })
      .finally(() =>
        // This card is only drawn for a browser Ably held a registration for,
        // so the press knows that without reading it again. It has to: the
        // activation clears that registration halfway through its round, and
        // a failed press that read it afterwards would find none, record this
        // browser as healthy, and take the card away as though the press had
        // worked.
        //
        // The press is not over until this lands. Releasing the button first
        // leaves it live over a card that still says push is off, so a reader
        // who presses again starts a second activation against the answer of
        // the first. Its own failure is caught rather than left to reject into
        // nothing, and the button comes back either way: a reader whose
        // browser could not be written down still gets to try again.
        recordPushRepairOutcome({
          hadRegistration: true,
          teardownVersion,
        })
          .catch((error: unknown) => {
            console.error("Failed to record the push repair outcome", error);
          })
          .finally(() => {
            setIsRequesting(false);
          }),
      );
  };

  if (
    permission === null ||
    // Nothing here can show a banner, so there is nothing to offer or explain.
    capability === "none"
  ) {
    return null;
  }

  // A quiet row: push is an offer, never a block, so it never takes the
  // fill or the rail an account notice can.
  const card = ({
    title,
    description,
    action,
    icon = BellRing,
  }: {
    title: string;
    description: string;
    action?: React.ReactNode;
    /** The bell stands for a notification. One card is about a gesture. */
    icon?: LucideIcon;
  }) => (
    <NotificationRequestRow
      emphasis="quiet"
      icon={icon}
      title={title}
      description={description}
      action={action}
    />
  );

  /**
   * An iPhone or iPad reading this in a tab.
   *
   * It comes before the permission gate below, and it is the reason that gate
   * is no longer part of the bail above: iOS Safari ships no Notification API
   * outside the installed app, so this card would read `unsupported` and draw
   * nothing on the one platform it has an answer for.
   *
   * No press. Nothing can put this app on a Home Screen for the reader, and
   * the settings page has less than nothing to offer them: its Push cells
   * write the account, so a trip there would record consent that wakes their
   * other devices and leaves this one silent.
   */
  if (capability === "install") {
    return card({
      title: t("browserPermissionInstallTitle"),
      description: t("browserPermissionInstallDescription"),
      icon: Share,
    });
  }

  // Past here every branch needs a permission to report or to ask for, and
  // this browser has no API holding one.
  if (permission === "unsupported") {
    return null;
  }

  /**
   * A browser the reader set up for push, that stopped receiving it.
   *
   * With the permission granted there is nothing left to ask for, so this is
   * the only thing this card has to say to such a reader, and it says it only
   * when the app-open repair has already tried and failed. A browser that
   * never turned push on has no registration to repair from and reads as
   * `healthy` here, which is what keeps this from nagging a reader who wants
   * push on their phone alone.
   */
  if (permission === "granted") {
    if (repairOutcome !== "quiet" || !sessionUserId || !pushWanted) {
      return null;
    }

    const failureMessage =
      restoreFailure === "unavailable"
        ? t("pushQuietUnavailable")
        : restoreFailure === "retry"
          ? t("pushQuietRetryFailed")
          : null;

    return (
      <>
        {/* Mounted before the retry, so the later text is announced. */}
        <p role="status" className="sr-only">
          {failureMessage}
        </p>
        {card({
          title: t("pushQuietTitle"),
          description: failureMessage ?? t("pushQuietDescription"),
          // A push service the browser lacks stays missing until the page reloads.
          action:
            restoreFailure === "unavailable" ? undefined : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={notificationRequestActionClassName}
                onPointerDown={(event) => {
                  // Keep the panel open while the subscription is being restored.
                  if (variant === "panel") {
                    event.preventDefault();
                  }
                }}
                onClick={handleRestorePush}
                loading={isRequesting}
              >
                {t("pushQuietRestore")}
              </Button>
            ),
        })}
      </>
    );
  }

  // The account page cannot lift a block either, so this state gets no link
  // to it: only the browser's own settings can, and the copy says so.
  if (permission === "denied") {
    return card({
      title: t("browserPermissionDeniedTitle"),
      description: t("browserPermissionDeniedDescription"),
    });
  }

  const handleEnable = () => {
    if (isRequesting) {
      return;
    }

    setIsRequesting(true);
    void requestBrowserNotificationPermission().finally(() => {
      setIsRequesting(false);
    });
  };

  // No push here, so the settings page has nothing to offer this reader: its
  // Push cells would record consent that reaches their other devices and
  // leave this browser silent. The permission is the one thing that still
  // works here, and it buys the banners this app renders while a tab is open.
  if (capability === "in-app") {
    return card({
      title: t("browserPermissionInAppTitle"),
      description: t("browserPermissionInAppDescription"),
      action: (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={notificationRequestActionClassName}
          onPointerDown={(event) => {
            // Keep the panel open while the OS permission dialog runs.
            if (variant === "panel") {
              event.preventDefault();
            }
          }}
          onClick={handleEnable}
          loading={isRequesting}
        >
          {t("browserPermissionEnable")}
        </Button>
      ),
    });
  }

  return card({
    title: t("browserPermissionTitle"),
    description: t("browserPermissionDescription"),
    action: (
      <Button
        asChild
        size="sm"
        variant="outline"
        className={notificationRequestActionClassName}
      >
        <Link href={NOTIFICATION_PREFERENCES_HREF} onClick={onNavigate}>
          {t("browserPermissionOpenSettings")}
        </Link>
      </Button>
    ),
  });
}
