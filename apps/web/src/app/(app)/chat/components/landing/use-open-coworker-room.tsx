"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";

import { ensureCoworkerDirectRoomAction } from "@/app/chat/actions";
import { notifyOrganizationChatRoomsChanged } from "@/components/chat/organization-chat-events";
import { useOpenCoworkerRoomRouteReset } from "@/hooks/effects/use-open-coworker-room-route-reset";

interface OpenCoworkerRoomApi {
  isPending: boolean;
  openCoworkerRoom: (coworkerId: string) => void;
  openingId: null | string;
}

const OpenCoworkerRoomContext = createContext<OpenCoworkerRoomApi | null>(null);

/**
 * Shared open-or-create coworker DM flow (landing CTA, coworker strip, gallery).
 *
 * One provider per surface so callers share pending state and cannot race two
 * concurrent room ensures.
 */
export function OpenCoworkerRoomProvider({
  children,
}: {
  children: ReactNode;
}) {
  const t = useTranslations("App.Chat.Landing");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [openingId, setOpeningId] = useState<null | string>(null);
  // Sync lock: isPending can lag one frame / drop after first await in
  // startTransition(async …), so a second click must not re-enter.
  const inFlightRef = useRef(false);

  // openingId stays set after router.push (see below). Next keeps the left
  // route alive in <Activity>, so back navigation would restore a CTA that
  // spins forever. Clear the lock when the route is shown again or the path
  // changes.
  useOpenCoworkerRoomRouteReset(() => {
    inFlightRef.current = false;
    setOpeningId(null);
  });

  const value = useMemo<OpenCoworkerRoomApi>(() => {
    function openCoworkerRoom(coworkerId: string) {
      if (inFlightRef.current || isPending) {
        return;
      }

      inFlightRef.current = true;
      setOpeningId(coworkerId);
      startTransition(async () => {
        let result: Awaited<ReturnType<typeof ensureCoworkerDirectRoomAction>>;
        try {
          result = await ensureCoworkerDirectRoomAction(coworkerId);
        } catch {
          // A rejected action (offline, server error) would otherwise leave
          // the CTA locked on its spinner.
          toast.error(t("cta.error"));
          inFlightRef.current = false;
          setOpeningId(null);
          return;
        }

        if (!result.ok || !result.value) {
          toast.error(result.ok ? t("cta.error") : result.error.message);
          inFlightRef.current = false;
          setOpeningId(null);
          return;
        }

        // Same order the rest of chat uses: tell the sidebar before navigating so
        // the new room is already in the list when the route renders.
        notifyOrganizationChatRoomsChanged(result.value);
        router.push(`/chat/rooms/${result.value.id}`);
        // Leave openingId set — the route change unmounts the caller, and
        // resetting here would flash the idle label on the CTA.
      });
    }

    return {
      isPending: isPending || openingId !== null,
      openCoworkerRoom,
      openingId,
    };
  }, [isPending, openingId, router, t]);

  return (
    <OpenCoworkerRoomContext.Provider value={value}>
      {children}
    </OpenCoworkerRoomContext.Provider>
  );
}

export function useOpenCoworkerRoom(): OpenCoworkerRoomApi {
  const ctx = useContext(OpenCoworkerRoomContext);
  if (!ctx) {
    throw new Error(
      "useOpenCoworkerRoom must be used within OpenCoworkerRoomProvider",
    );
  }
  return ctx;
}
