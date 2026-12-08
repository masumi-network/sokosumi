"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

import { useOpenNotification } from "@/app/components/use-open-notification";
import { useNotifications } from "@/contexts/notification-provider";
import {
  clearNotificationTargetFromUrl,
  NOTIFICATION_TARGET_PARAM,
  type NotificationTarget,
  parseNotificationTargetParam,
} from "@/lib/utils/notification-service-worker";

/**
 * Reads a notification target left on the URL during render via
 * `useSearchParams`, waits until the initial notification feed finishes
 * loading, then clears the URL parameter and opens the notification once.
 * Synchronizes with `window.history` and notification routing.
 */
export function useNotificationUrlTargetOpener(
  markRead: (id: string) => Promise<void>,
): void {
  const { isLoading } = useNotifications();
  const openNotification = useOpenNotification(markRead);
  const searchParams = useSearchParams();
  const rawTarget = searchParams?.get(NOTIFICATION_TARGET_PARAM) ?? null;
  const target = useMemo(
    () => (rawTarget === null ? null : parseNotificationTargetParam(rawTarget)),
    [rawTarget],
  );
  const handledRawRef = useRef<string | null>(null);

  /**
   * `handleSelectWorkspace` inside the hook is a new function on every render,
   * so the effect must not close over one render's copy. This keeps a stable
   * identity that runs the current one.
   */
  const openUrlTarget = useEffectEvent((nextTarget: NotificationTarget) => {
    // A banner whose click opened a window was unread when it was rendered.
    openNotification(nextTarget, false);
  });

  useEffect(() => {
    if (rawTarget === null) {
      return;
    }

    // A parameter that will not parse names no notification: spend it at once
    // rather than leaving a broken string in the address bar or sign-in links.
    if (!target) {
      clearNotificationTargetFromUrl();
      return;
    }

    // Held until the first list read settles. Marking a row read before the
    // list holds it leaves the optimistic update nothing to change, and the
    // snapshot that lands after it carries the row still unread: the reader
    // opens the notification and watches its badge stay. Core publishes
    // nothing for a mention read, so nothing would come along to correct it.
    //
    // `isLoading` falls on a failed read too, so a feed that will not load
    // delays the click rather than swallowing it.
    if (isLoading || handledRawRef.current === rawTarget) {
      return;
    }

    // Guarded against Strict Mode effect replay so a target already opened is
    // never opened twice.
    handledRawRef.current = rawTarget;

    // Spent here rather than on mount, so that the URL still carries the
    // target for the whole wait. `AuthSessionGuard` renders above the Suspense
    // boundary this component sits under (`app/(app)/layout.tsx:35`), probes
    // the session with the cookie cache disabled, and on a null answer
    // redirects to `/signin?returnUrl=` plus `window.location.pathname` and
    // `search` (`lib/utils/url.ts:39`). A push click arrives after a long
    // idle, which is when that probe is most likely to find the session gone.
    // Spending the parameter before it would sign the reader back in on `/`
    // with the notification lost, because nothing but this component's state
    // held it and that state does not survive the redirect.
    clearNotificationTargetFromUrl();
    openUrlTarget(target);
  }, [rawTarget, target, isLoading]);
}
