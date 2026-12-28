import "server-only";

import type {
  GetTransactionsData,
  TransactionHistoryItem,
} from "@sokosumi/core-client";
import { coreClient } from "@/lib/clients/core.client";

type TransactionQuery = NonNullable<GetTransactionsData["query"]>;

export interface ListHistoryParams {
  cursor?: string | null;
  limit?: number;
  projectId?: TransactionQuery["projectId"];
  coworkerId?: TransactionQuery["coworkerId"];
  q?: TransactionQuery["q"];
  scope?: TransactionQuery["scope"];
  taskId?: TransactionQuery["taskId"];
  types?: TransactionQuery["types"];
}

export type { TransactionHistoryItem };

/**
 * The credit ledger behind Transactions.
 *
 * `GET /v1/transactions`, not `GET /v1/history`: the feed endpoint still backs
 * the Cmd+K palette, which has to find a task or a job that never charged.
 */
export const historyService = (() => {
  async function listHistory(params: ListHistoryParams = {}): Promise<{
    history: TransactionHistoryItem[];
    pagination: {
      cursor: string | null;
      limit: number;
      total: number;
      nextCursor: string | null;
    } | null;
  }> {
    const result = await coreClient.getTransactions({
      cursor: params.cursor ?? undefined,
      limit: params.limit,
      projectId: params.projectId,
      coworkerId: params.coworkerId,
      q: params.q,
      scope: params.scope,
      taskId: params.taskId,
      types: params.types,
    });

    return {
      history: result.data,
      pagination: result.meta?.pagination ?? null,
    };
  }

  /** Credits spent per UTC day over the last 30 days, under the list's filters. */
  async function listDailySpend(
    params: Omit<ListHistoryParams, "cursor" | "limit"> = {},
  ): Promise<Array<{ date: string; credits: number }>> {
    const result = await coreClient.getTransactionsDaily({
      projectId: params.projectId,
      coworkerId: params.coworkerId,
      q: params.q,
      scope: params.scope,
      taskId: params.taskId,
      types: params.types,
    });

    return result.data;
  }

  /**
   * Net credits one Task took in the active workspace, with its row count.
   * Spend billed to another workspace (before the Task moved) is not in it.
   */
  async function getTaskTotal(
    taskId: string,
  ): Promise<{ credits: number; count: number }> {
    const result = await coreClient.getTransactionsTotal({
      scope: "workspace",
      taskId,
    });

    return result.data;
  }

  return {
    listHistory,
    listDailySpend,
    getTaskTotal,
  };
})();
