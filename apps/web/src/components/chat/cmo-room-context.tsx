"use client";

import type {
  CmoChatWorkItem,
  CmoChatWorkTable,
  CmoOverview,
} from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo } from "react";

import { useSession } from "@/lib/auth/auth.client";
import { chatQueryKeys } from "@/queries/chat";

/**
 * Work kinds already represented by native `ChatResultPreview` cards stay on
 * `ResultPreviews`; the remaining CMO-specific work cards render inline under
 * Cuso's message.
 */
const INLINE_CMO_WORK_KINDS = new Set<CmoChatWorkItem["kind"]>([
  "table",
  "contacts",
  "seo_saved",
  "seo",
  "audit",
  "question",
  "run",
]);

const ACTIVE_PRODUCTION_STATES = new Set(["planning", "starting", "running"]);

const CMO_ROOM_POLL_MS = 15_000;

export interface CmoRoomContextValue {
  projectId: string;
  overview: CmoOverview | null;
  work: CmoChatWorkItem[];
  inlineWorkByTurnId: Map<string, CmoChatWorkItem[]>;
}

const CmoRoomContext = createContext<CmoRoomContextValue | null>(null);

export function useCmoRoomContext(): CmoRoomContextValue | null {
  return useContext(CmoRoomContext);
}

/** Loads the full text of a CMO chat work item through the authenticated Web route. */
export async function loadCmoChatWorkText(
  projectId: string,
  workId: string,
): Promise<string | null> {
  const response = await fetch(
    `/api/chat/cmo/${encodeURIComponent(projectId)}/work/${encodeURIComponent(workId)}/text`,
    { credentials: "same-origin", cache: "no-store" },
  );
  if (!response.ok) return null;
  const payload = (await response.json()) as { data?: { text?: string } };
  return typeof payload.data?.text === "string" ? payload.data.text : null;
}

/** Loads all rows of a table Cuso made through the authenticated Web route. */
export async function loadCmoChatWorkTable(
  projectId: string,
  workId: string,
): Promise<CmoChatWorkTable["table"] | null> {
  const response = await fetch(
    `/api/chat/cmo/${encodeURIComponent(projectId)}/work/${encodeURIComponent(workId)}/table`,
    { credentials: "same-origin", cache: "no-store" },
  );
  if (!response.ok) return null;
  const payload = (await response.json()) as { data?: CmoChatWorkTable };
  return payload.data?.table ?? null;
}

interface CmoRoomApiPayload {
  data?: {
    overview?: CmoOverview;
    work?: CmoChatWorkItem[];
  };
}

/** Provides live CMO overview and chat-work data to a `# Cuso` room. */
export function CmoRoomProvider({
  projectId,
  children,
}: {
  projectId: string | null;
  children: ReactNode;
}) {
  const { data: session } = useSession();
  const viewerId = session?.user.id;
  const query = useQuery({
    queryKey: chatQueryKeys.cmoRoom(
      {
        userId: viewerId,
        workspaceId: session?.session.activeOrganizationId,
      },
      projectId ?? "",
    ),
    enabled: Boolean(projectId && viewerId),
    queryFn: async ({ signal }) => {
      if (!projectId) return { overview: null, work: [] as CmoChatWorkItem[] };
      const response = await fetch(
        `/api/chat/cmo/${encodeURIComponent(projectId)}`,
        { signal, credentials: "same-origin", cache: "no-store" },
      );
      if (!response.ok) {
        throw new Error(`Failed to load CMO room (${response.status})`);
      }
      const payload = (await response.json()) as CmoRoomApiPayload;
      return {
        overview: payload.data?.overview ?? null,
        work: payload.data?.work ?? [],
      };
    },
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (current) => {
      const data = current.state.data;
      if (!data?.overview) return false;
      const liveProduction = ACTIVE_PRODUCTION_STATES.has(
        data.overview.production.state,
      );
      const liveBot = data.overview.botStatus === "RUNNING";
      const liveWork = data.work.some((item) => item.state === "making");
      return liveProduction || liveBot || liveWork ? CMO_ROOM_POLL_MS : false;
    },
  });

  const value = useMemo<CmoRoomContextValue | null>(() => {
    if (!projectId) return null;
    const overview = query.data?.overview ?? null;
    const work = query.data?.work ?? [];
    const inlineWorkByTurnId = new Map<string, CmoChatWorkItem[]>();
    for (const item of work) {
      if (!INLINE_CMO_WORK_KINDS.has(item.kind)) continue;
      const turnId = item.sourceTurnId ?? item.turnId;
      if (!turnId) continue;
      const existing = inlineWorkByTurnId.get(turnId);
      if (existing) {
        existing.push(item);
      } else {
        inlineWorkByTurnId.set(turnId, [item]);
      }
    }
    return { projectId, overview, work, inlineWorkByTurnId };
  }, [projectId, query.data]);

  return (
    <CmoRoomContext.Provider value={value}>{children}</CmoRoomContext.Provider>
  );
}
