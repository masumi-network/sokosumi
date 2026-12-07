"use server";

import {
  applyHistoryProjectAllowlist,
  type HistoryFilters,
  parseHistoryFilters,
  resolveHistoryApiTypes,
} from "@/app/history/utils/history-filters";
import { getProjectFilterOptions } from "@/lib/helpers/project-filter-options";
import {
  historyService,
  type TransactionHistoryItem,
} from "@/lib/services/history.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

import { HISTORY_PAGE_LIMIT } from "./constants";

interface LoadMoreHistoryParams extends AuthenticatedRequest {
  cursor: string | null;
  filters: HistoryFilters;
}

export const loadMoreHistory = withSession<
  LoadMoreHistoryParams,
  {
    history: TransactionHistoryItem[];
    nextCursor: string | null;
  }
>(async ({ cursor, filters, session }) => {
  const activeOrganizationId = session.session.activeOrganizationId ?? null;
  const resolvedFilters = applyHistoryProjectAllowlist(
    parseHistoryFilters(
      {
        q: filters.q ?? undefined,
        scope: filters.scope,
        type: filters.type ?? undefined,
        projectId: filters.projectId ?? undefined,
        coworkerId: filters.coworkerId ?? undefined,
        taskId: filters.taskId ?? undefined,
      },
      activeOrganizationId,
    ),
    await getProjectFilterOptions(filters.projectId),
  );
  const page = await historyService.listHistory({
    cursor,
    limit: HISTORY_PAGE_LIMIT,
    projectId: resolvedFilters.projectId ?? undefined,
    coworkerId: resolvedFilters.coworkerId ?? undefined,
    q: resolvedFilters.q ?? undefined,
    scope: resolvedFilters.scope,
    taskId: resolvedFilters.taskId ?? undefined,
    types: resolveHistoryApiTypes(resolvedFilters.type),
  });

  return {
    history: page.history,
    nextCursor: page.pagination?.nextCursor ?? null,
  };
});
