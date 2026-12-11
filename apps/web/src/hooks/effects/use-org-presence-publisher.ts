"use client";

import {
  type ChatPresenceMemberData,
  makeOrgPresenceChannelName,
} from "@sokosumi/utils";
import type * as Ably from "ably";
import { useAbly } from "ably/react";
import { useEffect, useRef } from "react";
import { authorizeAbly } from "@/lib/ably/authorize.client";
import { organizationIdsFromAblyCapability } from "@/lib/ably/organization-ids-from-ably-capability";
import { getRealtimeChannelEnvironment } from "@/lib/ably/realtime-channel-environment";
import { safeDetachChannel } from "@/lib/ably/safe-detach-channel";
import {
  ORG_PRESENCE_PUBLISH_MIN_INTERVAL_MS,
  shouldPublishOrgPresenceUpdate,
} from "@/lib/ably/should-publish-org-presence";
import { CHAT_ACTIVITY_EVENTS } from "@/lib/chat/reader-activity";

/** Local recheck only; unchanged payloads still do not publish. */
const PRESENCE_IDLE_TICK_MS = 30_000;

function buildPresenceData(
  lastActiveAt: number,
  visible: boolean,
): ChatPresenceMemberData {
  return { lastActiveAt, visible };
}

/**
 * Enter Ably Presence only on the active organization (ADR-0003). Other orgs
 * on the token stay offline. Updates lastActiveAt / visible from browser
 * activity and visibility. Unchanged idle presence does not publish; activity
 * refreshes lastActiveAt on a ~4 min throttle. A 30s local tick only rechecks;
 * it is not an Ably message. Visibility, enter, and reconnect force publish.
 * Owns channel attach/detach for presence channels (map only subscribes).
 */
export function useOrgPresencePublisher(organizationId: string | null): void {
  const ably = useAbly();
  const lastActiveAtRef = useRef(Date.now());
  const lastPublishedAtRef = useRef(0);
  const lastPublishedRef = useRef<ChatPresenceMemberData | null>(null);
  const organizationIdRef = useRef(organizationId);
  organizationIdRef.current = organizationId;
  const syncRef = useRef<() => void>(() => undefined);

  // Workspace switch must leave-then-enter on the same effect. Remounting
  // fire-and-forgets leave and can wipe a later re-enter of the same channel.
  useEffect(() => {
    let cancelled = false;
    const channels = new Map<string, Ably.RealtimeChannel>();
    /** Coalesce mount + connected so authorize never overlaps. */
    let syncInFlight = false;
    let syncQueued = false;

    async function publishPresence(force: boolean): Promise<void> {
      if (cancelled) {
        return;
      }
      const visible = !document.hidden;
      const now = Date.now();
      const lastActiveAt = lastActiveAtRef.current;
      const data = buildPresenceData(lastActiveAt, visible);

      const shouldPublish = shouldPublishOrgPresenceUpdate({
        force,
        next: data,
        lastPublished: lastPublishedRef.current,
        lastPublishedAt: lastPublishedAtRef.current,
        now,
        minIntervalMs: ORG_PRESENCE_PUBLISH_MIN_INTERVAL_MS,
      });

      if (!shouldPublish || channels.size === 0) {
        return;
      }

      const results = await Promise.all(
        [...channels.values()].map(async (channel) => {
          if (cancelled) {
            return false;
          }
          try {
            await channel.presence.update(data);
            return true;
          } catch {
            if (cancelled) {
              return false;
            }
            try {
              await channel.presence.enter(data);
              return true;
            } catch (error) {
              if (!cancelled) {
                console.error("Ably presence enter/update failed:", error);
              }
              return false;
            }
          }
        }),
      );

      if (cancelled) {
        return;
      }

      if (results.length > 0 && results.every(Boolean)) {
        lastPublishedAtRef.current = now;
        lastPublishedRef.current = data;
      }
    }

    async function leaveChannelsNotIn(nextNames: Set<string>): Promise<void> {
      for (const [name, channel] of channels) {
        if (cancelled) {
          return;
        }
        if (!nextNames.has(name)) {
          try {
            await channel.presence.leave();
          } catch {
            // ignore leave errors on detach
          }
          safeDetachChannel(channel);
          channels.delete(name);
        }
      }
    }

    async function runSyncOnce(): Promise<void> {
      if (cancelled) {
        return;
      }
      const keepBeforeAuthorize = new Set<string>();
      const organizationIdBeforeAuthorize = organizationIdRef.current;
      if (organizationIdBeforeAuthorize != null) {
        keepBeforeAuthorize.add(
          makeOrgPresenceChannelName(
            organizationIdBeforeAuthorize,
            getRealtimeChannelEnvironment(),
          ),
        );
      }
      await leaveChannelsNotIn(keepBeforeAuthorize);
      if (cancelled) {
        return;
      }

      const nextNames = new Set<string>();
      if (organizationIdRef.current != null) {
        let tokenDetails: Ably.TokenDetails | null = null;
        try {
          tokenDetails = await authorizeAbly(ably);
        } catch (error) {
          if (!cancelled) {
            console.error("Ably authorize for presence failed:", error);
          }
        }
        if (cancelled) {
          return;
        }
        // Switch during authorize must not enter the org captured at start.
        const currentOrganizationId = organizationIdRef.current;
        if (tokenDetails != null && currentOrganizationId != null) {
          const grantedIds =
            organizationIdsFromAblyCapability(tokenDetails.capability) ?? [];
          if (grantedIds.includes(currentOrganizationId)) {
            nextNames.add(
              makeOrgPresenceChannelName(
                currentOrganizationId,
                getRealtimeChannelEnvironment(),
              ),
            );
          }
        }
      }

      await leaveChannelsNotIn(nextNames);

      if (cancelled) {
        return;
      }

      // Ensure the active org channel is tracked, then force enter/update.
      // Skipping an already-tracked channel leaves self offline after hard
      // reconnect (Ably only auto-restores presence on resume).
      for (const name of nextNames) {
        if (cancelled) {
          return;
        }
        if (!channels.has(name)) {
          channels.set(name, ably.channels.get(name));
        }
      }
      await publishPresence(true);
    }

    async function syncChannels(): Promise<void> {
      if (syncInFlight) {
        syncQueued = true;
        return;
      }
      syncInFlight = true;
      try {
        do {
          syncQueued = false;
          await runSyncOnce();
        } while (syncQueued && !cancelled);
      } finally {
        syncInFlight = false;
      }
    }

    function handleActivity() {
      lastActiveAtRef.current = Date.now();
      void publishPresence(false);
    }

    function handleVisibility() {
      if (!document.hidden) {
        lastActiveAtRef.current = Date.now();
      }
      void publishPresence(true);
    }

    syncRef.current = () => {
      void syncChannels();
    };

    for (const event of CHAT_ACTIVITY_EVENTS) {
      window.addEventListener(event, handleActivity, { passive: true });
    }
    window.addEventListener("focus", handleActivity);
    document.addEventListener("visibilitychange", handleVisibility);

    const intervalId = window.setInterval(() => {
      void publishPresence(false);
    }, PRESENCE_IDLE_TICK_MS);

    const onConnected = () => {
      void syncChannels();
    };
    ably.connection.on("connected", onConnected);

    return () => {
      cancelled = true;
      syncQueued = false;
      syncRef.current = () => undefined;
      for (const event of CHAT_ACTIVITY_EVENTS) {
        window.removeEventListener(event, handleActivity);
      }
      window.removeEventListener("focus", handleActivity);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(intervalId);
      ably.connection.off("connected", onConnected);

      for (const channel of channels.values()) {
        void channel.presence.leave().catch(() => undefined);
        safeDetachChannel(channel);
      }
      channels.clear();
    };
  }, [ably]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(ably): A new Ably client re-enters presence once the setup effect above has installed its sync.
  // biome-ignore lint/correctness/useExhaustiveDependencies(organizationId): A workspace switch leaves the old org presence channel and enters the new one; the sync reads organizationIdRef.
  useEffect(() => {
    syncRef.current();
  }, [ably, organizationId]);
}
