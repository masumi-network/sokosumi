"use client";

import {
  CALENDAR_ACCESS_REVOKED_EVENT_NAME,
  CALENDAR_INVALIDATED_EVENT_NAME,
  makeUserCalendarControlChannelName,
  makeWorkspaceCalendarChannelName,
} from "@sokosumi/utils";
import type * as Ably from "ably";
import { useAbly } from "ably/react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";
import { z } from "zod";
import { useCalendarRefresh } from "@/hooks/use-calendar-refresh";
import { recordAblyConnectionState } from "@/lib/ably/ably-connection-health-store";
import { authorizeAbly } from "@/lib/ably/authorize.client";
import { getRealtimeChannelEnvironment } from "@/lib/ably/realtime-channel-environment";
import {
  isExpectedAblyChannelLifecycleError,
  safeDetachChannel,
} from "@/lib/ably/safe-detach-channel";
import { OPEN_SURFACE_SELECTOR } from "@/lib/utils/is-editable-keyboard-target";

const calendarInvalidationEventSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  projectId: z.string().nullable(),
  calendarRevision: z.number().int().nonnegative(),
  payload: z.unknown(),
});

const calendarAccessRevokedEventSchema = z.object({
  workspaceId: z.string().min(1),
  organizationId: z.string().min(1),
  at: z.string().datetime(),
});

const CALENDAR_REFRESH_COALESCE_MS = 50;
const CALENDAR_AUTH_RETRY_MS = 5_000;
const RETURN_REFRESH_THROTTLE_MS = 30_000;

const FIELD_SELECTOR =
  'input:not([type="hidden"]), textarea, [contenteditable=""], [contenteditable="true"]';

/** Closed, or kept in the DOM unseen, as a left route's portals are (Activity). */
function isShown(surface: Element): boolean {
  for (let el: Element | null = surface; el; el = el.parentElement) {
    if (
      el.hasAttribute("hidden") ||
      el.getAttribute("data-state") === "closed" ||
      getComputedStyle(el).display === "none"
    ) {
      return false;
    }
  }
  return true;
}

/** An open dialog or popover with a field: a refresh could disturb what is typed. */
function hasOpenInput(): boolean {
  return Array.from(document.querySelectorAll(OPEN_SURFACE_SELECTOR)).some(
    (surface) =>
      surface.querySelector(FIELD_SELECTOR) !== null && isShown(surface),
  );
}

function hasSubscribeCapability(
  capability: unknown,
  channelName: string,
): boolean | null {
  let capabilityMap: Record<string, unknown>;
  if (capability == null) {
    return null;
  }
  if (typeof capability === "string") {
    try {
      const parsed: unknown = JSON.parse(capability);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
      }
      capabilityMap = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (typeof capability === "object" && !Array.isArray(capability)) {
    capabilityMap = capability as Record<string, unknown>;
  } else {
    return null;
  }

  const operations = capabilityMap[channelName];
  return Array.isArray(operations) && operations.includes("subscribe");
}

export interface UseCalendarRealtimeOptions {
  currentUserId: string;
  workspaceId: string;
  /** Local cleanup on access loss; the hook itself redirects and refreshes. */
  onAccessRevoked?: () => void;
  onInvalidated: () => void;
}

// Synchronizes the active workspace calendar with Ably realtime invalidation and access-revocation channels.
export function useCalendarRealtime({
  currentUserId,
  workspaceId,
  onAccessRevoked,
  onInvalidated,
}: UseCalendarRealtimeOptions): void {
  const ably = useAbly();
  const router = useRouter();
  const refreshCalendar = useCalendarRefresh();
  const notifyAccessRevoked = useEffectEvent(() => {
    onAccessRevoked?.();
  });
  const notifyInvalidated = useEffectEvent(() => {
    onInvalidated();
  });
  const lifecycleRef = useRef<{
    scope: {
      ably: Ably.Realtime;
      currentUserId: string;
      workspaceId: string;
    } | null;
    replayPending: boolean;
    needsResync: boolean;
    returnedAt: number;
  }>({
    returnedAt: Number.NEGATIVE_INFINITY,
    scope: null,
    replayPending: false,
    needsResync: false,
  });

  useEffect(() => {
    const lifecycle = lifecycleRef.current;
    const sameScope =
      lifecycle.scope !== null &&
      lifecycle.scope.ably === ably &&
      lifecycle.scope.currentUserId === currentUserId &&
      lifecycle.scope.workspaceId === workspaceId;
    // StrictMode's mount replay runs cleanup and setup back-to-back in the
    // same synchronous turn with the same scope. Any Activity hide (even
    // before initial attach resolves) outlives that microtask, so reveal
    // refreshes once.
    const isStrictReplay = lifecycle.replayPending && sameScope;
    lifecycle.replayPending = false;
    if (lifecycle.scope !== null && !isStrictReplay) {
      lifecycle.needsResync = true;
    }
    lifecycle.scope = { ably, currentUserId, workspaceId };

    let cancelled = false;
    let settled = false;
    let revoked = false;
    let calendarSubscribed = false;
    let controlSubscribed = false;
    let syncGeneration = 0;
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
    queueMicrotask(() => {
      if (!cancelled) {
        settled = true;
      }
    });
    const calendarChannelName = makeWorkspaceCalendarChannelName(
      workspaceId,
      currentUserId,
      getRealtimeChannelEnvironment(),
    );
    const calendarChannel = ably.channels.get(calendarChannelName);
    const controlChannel = ably.channels.get(
      makeUserCalendarControlChannelName(
        currentUserId,
        getRealtimeChannelEnvironment(),
      ),
    );

    function handleInvalidated(message: Ably.Message) {
      const parsed = calendarInvalidationEventSchema.safeParse(message.data);
      if (
        !parsed.success ||
        parsed.data.workspaceId !== workspaceId ||
        revoked
      ) {
        if (!parsed.success) {
          console.error(
            "Failed to parse calendar_invalidated event",
            message,
            parsed.error,
          );
        }
        return;
      }

      // Reject pending pages immediately without discarding an open editor.
      notifyInvalidated();
      if (!refreshTimeout) {
        refreshTimeout = setTimeout(() => {
          refreshTimeout = undefined;
          refreshCalendar();
        }, CALENDAR_REFRESH_COALESCE_MS);
      }
    }

    function detachCalendar() {
      if (!calendarSubscribed) {
        return;
      }
      calendarChannel.unsubscribe(
        CALENDAR_INVALIDATED_EVENT_NAME,
        handleInvalidated,
      );
      safeDetachChannel(calendarChannel);
      calendarSubscribed = false;
    }

    function revokeActiveWorkspace() {
      if (revoked) {
        return;
      }
      revoked = true;
      syncGeneration += 1;
      clearTimeout(refreshTimeout);
      refreshTimeout = undefined;
      detachCalendar();
      notifyAccessRevoked();
      router.replace("/");
      router.refresh();
    }

    function scheduleSyncRetry(
      generation: number,
      error: unknown,
      message: string,
    ) {
      if (!cancelled && !revoked && generation === syncGeneration) {
        retryTimeout = setTimeout(() => {
          void syncAccess(true);
        }, CALENDAR_AUTH_RETRY_MS);
        if (!isExpectedAblyChannelLifecycleError(error)) {
          console.error(message, error);
        }
      }
    }

    async function syncAccess(resync: boolean) {
      clearTimeout(retryTimeout);
      const generation = ++syncGeneration;
      try {
        if (controlSubscribed) {
          await controlChannel.attach();
        } else {
          const subscription = controlChannel.subscribe(
            CALENDAR_ACCESS_REVOKED_EVENT_NAME,
            handleAccessRevoked,
          );
          controlSubscribed = true;
          await subscription;
        }
      } catch (error) {
        scheduleSyncRetry(
          generation,
          error,
          "Failed to attach Ably Calendar control channel",
        );
        return;
      }
      if (cancelled || revoked || generation !== syncGeneration) {
        return;
      }

      let tokenDetails: Ably.TokenDetails;
      try {
        tokenDetails = await authorizeAbly(ably);
      } catch (error) {
        if (!cancelled && !revoked && generation === syncGeneration) {
          retryTimeout = setTimeout(() => {
            void syncAccess(true);
          }, CALENDAR_AUTH_RETRY_MS);
          console.error("Failed to authorize Ably for Calendar", error);
        }
        return;
      }
      if (cancelled || revoked || generation !== syncGeneration) {
        return;
      }

      if (
        hasSubscribeCapability(tokenDetails.capability, calendarChannelName) ===
        false
      ) {
        revokeActiveWorkspace();
        return;
      }

      if (!calendarSubscribed) {
        try {
          const subscription = calendarChannel.subscribe(
            CALENDAR_INVALIDATED_EVENT_NAME,
            handleInvalidated,
          );
          calendarSubscribed = true;
          await subscription;
        } catch (error) {
          scheduleSyncRetry(
            generation,
            error,
            "Failed to attach Ably Calendar workspace channel",
          );
          return;
        }
      } else {
        try {
          await calendarChannel.attach();
        } catch (error) {
          scheduleSyncRetry(
            generation,
            error,
            "Failed to attach Ably Calendar workspace channel",
          );
          return;
        }
      }
      if (cancelled || revoked || generation !== syncGeneration) {
        return;
      }
      if (resync || lifecycle.needsResync) {
        lifecycle.needsResync = false;
        refreshCalendar();
      }
    }

    function handleAccessRevoked(message: Ably.Message) {
      const parsed = calendarAccessRevokedEventSchema.safeParse(message.data);
      if (!parsed.success || revoked) {
        if (!parsed.success) {
          console.error(
            "Failed to parse calendar_access_revoked event",
            message,
            parsed.error,
          );
        }
        return;
      }

      if (parsed.data.workspaceId !== workspaceId) {
        void syncAccess(false);
        return;
      }

      // A control message can arrive after this user has already rejoined.
      // Refresh capability first; only a token that still lacks the exact
      // workspace channel is authoritative enough to evict local state.
      void syncAccess(true);
    }

    // No refresh on a fresh mount: it re-read the whole page a second or two
    // after it loaded. Accepted gap: a change committed between the server
    // render and the subscription shows on the next focus, visibility,
    // reconnect or invalidation (docs/agents/web-ui.md, Realtime refreshes).
    void syncAccess(lifecycle.needsResync);

    const handleRecovery = () => {
      void syncAccess(true);
    };
    // Keep recovery history per Ably client so a drop that began before this
    // hook subscribed still refreshes once on recovery; classify each change
    // once (ignoring same-state updates such as token reauthorization).
    let lastRecoveryEpoch = recordAblyConnectionState(
      ably,
      ably.connection.state,
    );
    const handleConnectionState = (change: Ably.ConnectionStateChange) => {
      const recoveryEpoch = recordAblyConnectionState(
        ably,
        ably.connection.state,
        change,
      );
      if (recoveryEpoch > lastRecoveryEpoch) {
        lastRecoveryEpoch = recoveryEpoch;
        handleRecovery();
      }
    };
    // One return fires both `focus` and `visibilitychange`; the throttle
    // makes them one refresh.
    const handleReturn = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lifecycle.returnedAt < RETURN_REFRESH_THROTTLE_MS ||
        hasOpenInput()
      ) {
        return;
      }
      lifecycle.returnedAt = Date.now();
      handleRecovery();
    };

    window.addEventListener("focus", handleReturn);
    window.addEventListener("online", handleRecovery);
    document.addEventListener("visibilitychange", handleReturn);
    ably.connection.on(handleConnectionState);

    return () => {
      if (settled) {
        lifecycle.needsResync = true;
      } else {
        lifecycle.replayPending = true;
        queueMicrotask(() => {
          if (lifecycle.replayPending) {
            lifecycle.replayPending = false;
            lifecycle.needsResync = true;
          }
        });
      }
      cancelled = true;
      revoked = true;
      syncGeneration += 1;
      clearTimeout(refreshTimeout);
      clearTimeout(retryTimeout);
      window.removeEventListener("focus", handleReturn);
      window.removeEventListener("online", handleRecovery);
      document.removeEventListener("visibilitychange", handleReturn);
      ably.connection.off(handleConnectionState);
      detachCalendar();
      if (controlSubscribed) {
        controlChannel.unsubscribe(
          CALENDAR_ACCESS_REVOKED_EVENT_NAME,
          handleAccessRevoked,
        );
        safeDetachChannel(controlChannel);
      }
    };
  }, [ably, currentUserId, refreshCalendar, router, workspaceId]);
}
