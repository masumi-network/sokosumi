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
import { useEffect, useRef } from "react";
import { z } from "zod";
import { authorizeAbly } from "@/lib/ably/authorize.client";
import { getRealtimeChannelEnvironment } from "@/lib/ably/realtime-channel-environment";
import {
  isExpectedAblyChannelLifecycleError,
  safeDetachChannel,
} from "@/lib/ably/safe-detach-channel";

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
  onAccessRevoked: () => void;
  onInvalidated: () => void;
}

export function useCalendarRealtime({
  currentUserId,
  workspaceId,
  onAccessRevoked,
  onInvalidated,
}: UseCalendarRealtimeOptions): void {
  const ably = useAbly();
  const router = useRouter();
  const onAccessRevokedRef = useRef(onAccessRevoked);
  onAccessRevokedRef.current = onAccessRevoked;
  const onInvalidatedRef = useRef(onInvalidated);
  onInvalidatedRef.current = onInvalidated;
  // A fresh mount shows the page the server just rendered; only a later run
  // (an Activity reveal, a workspace switch) can show an old one.
  const mounted = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let revoked = false;
    let calendarSubscribed = false;
    let controlSubscribed = false;
    let syncGeneration = 0;
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let retryTimeout: ReturnType<typeof setTimeout> | undefined;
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
      onInvalidatedRef.current();
      if (!refreshTimeout) {
        refreshTimeout = setTimeout(() => {
          refreshTimeout = undefined;
          router.refresh();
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
      onAccessRevokedRef.current();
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
      if (resync) {
        router.refresh();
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
    void syncAccess(mounted.current);
    mounted.current = true;

    const handleRecovery = () => {
      void syncAccess(true);
    };
    // The first connect of a fresh client is not a recovery: nothing was missed.
    let connectedBefore = ably.connection.state === "connected";
    const handleConnected = () => {
      if (!connectedBefore) {
        connectedBefore = true;
        return;
      }
      handleRecovery();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        handleRecovery();
      }
    };

    window.addEventListener("focus", handleRecovery);
    window.addEventListener("online", handleRecovery);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    ably.connection.on("connected", handleConnected);

    return () => {
      cancelled = true;
      revoked = true;
      syncGeneration += 1;
      clearTimeout(refreshTimeout);
      clearTimeout(retryTimeout);
      window.removeEventListener("focus", handleRecovery);
      window.removeEventListener("online", handleRecovery);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      ably.connection.off("connected", handleConnected);
      detachCalendar();
      controlChannel.unsubscribe(
        CALENDAR_ACCESS_REVOKED_EVENT_NAME,
        handleAccessRevoked,
      );
      safeDetachChannel(controlChannel);
    };
  }, [ably, currentUserId, router, workspaceId]);
}
