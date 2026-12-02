"use client";

import type { SeoAuditSummary } from "@sokosumi/core-client";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/lib/auth/auth.client";
import { seoViewerHeaders } from "@/lib/seo/owner";
import {
  SEO_AUDIT_LIST_PAGE_MAX,
  seoAuditListRefetchMs,
} from "./seo-audit-status";

type AuditListScope = {
  projectId: string | null;
  archived: boolean;
  cursor: string | null;
  /** The rows are a ranked search: keep their order, refresh each one. */
  searching: boolean;
};

export type SeoAuditListPage = {
  audits: SeoAuditSummary[];
  nextCursor: string | null;
};

/** TanStack Query's default retry count, kept for a read that can pass on the next try. */
const TRANSIENT_RETRIES = 3;
/** 4xx statuses that can pass on the next try: a timeout and a rate limit. */
const TRANSIENT_CLIENT_STATUSES = new Set([408, 429]);

class AuditListReadError extends Error {
  constructor(readonly status: number) {
    super(`Audit list read ${status}`);
  }
}

/**
 * A read that fails the same way each time (signed out, other workspace, a missing Project or cursor):
 * neither a retry nor the next poll sends it again.
 */
const isPermanent = (error: unknown) =>
  error instanceof AuditListReadError &&
  error.status >= 400 &&
  error.status < 500 &&
  !TRANSIENT_CLIENT_STATUSES.has(error.status);

/**
 * The Audit list the server rendered, read again while a check is open. The server list sits in a cache, so a
 * page refresh cannot be trusted to bring the new status; this reads only the list. Rows and the next-page cursor
 * come from the same read, so a new row on top never makes the More link skip one.
 */
export function useSeoAuditList(
  server: SeoAuditListPage,
  { projectId, archived, cursor, searching }: AuditListScope,
): SeoAuditListPage {
  const { data: session } = useSession();
  const read = async (
    pageCursor: string | null,
    signal: AbortSignal,
    ids?: string[],
  ): Promise<SeoAuditListPage> => {
    const search = new URLSearchParams();
    if (projectId) search.set("projectId", projectId);
    if (archived) search.set("status", "archived");
    if (pageCursor) search.set("cursor", pageCursor);
    if (ids) {
      search.set("limit", String(ids.length));
      search.set("ids", ids.join(","));
    }
    const response = await fetch(`/api/seo/audits?${search}`, {
      signal,
      credentials: "same-origin",
      cache: "no-store",
      headers: seoViewerHeaders(
        session?.user.id,
        session?.session.activeOrganizationId,
      ),
    });
    if (!response.ok) throw new AuditListReadError(response.status);
    const body = await response.json();
    return {
      audits: body.audits,
      nextCursor: body.pagination?.nextCursor ?? null,
    };
  };
  const query = useQuery({
    // A new server list (after an archive, say) is a new entry, so a cached poll never hides it.
    queryKey: [
      "seo-audit-list",
      session?.session.activeOrganizationId,
      session?.user.id,
      projectId,
      archived,
      cursor,
      searching,
      server.audits,
      server.nextCursor,
    ],
    queryFn: async ({ signal }): Promise<SeoAuditListPage> => {
      if (!searching) return read(cursor, signal);
      // The search ranked the Audits on the server: read again only the rows it shows, in Core's largest pages,
      // and keep their order. A row the read no longer returns (archived, deleted) leaves the list.
      const ids = server.audits.map((audit) => audit.id);
      const pages = await Promise.all(
        Array.from(
          { length: Math.ceil(ids.length / SEO_AUDIT_LIST_PAGE_MAX) },
          (_, index) =>
            read(
              null,
              signal,
              ids.slice(
                index * SEO_AUDIT_LIST_PAGE_MAX,
                (index + 1) * SEO_AUDIT_LIST_PAGE_MAX,
              ),
            ),
        ),
      );
      const byId = new Map(
        pages.flatMap((page) => page.audits).map((audit) => [audit.id, audit]),
      );
      return {
        audits: server.audits.flatMap((audit) => byId.get(audit.id) ?? []),
        nextCursor: server.nextCursor,
      };
    },
    initialData: server,
    // The server list is the first read. Polling starts only for an open check.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    enabled: !!session?.user.id,
    retry: (failures, error) =>
      !isPermanent(error) && failures < TRANSIENT_RETRIES,
    // A failed read keeps the last rows and reads again while they hold a check slot or a young open check.
    refetchInterval: (state) =>
      isPermanent(state.state.error)
        ? false
        : seoAuditListRefetchMs(
            (state.state.data ?? server).audits,
            new Date(),
          ),
  });
  return query.data ?? server;
}
