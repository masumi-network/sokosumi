"use client";

import { useEffect, useEffectEvent, useRef } from "react";

interface AutoSyncAccount {
  id: string;
  status: string;
  sync?: { mayAutoRequest?: boolean } | null;
}

interface UseSocialPostStatisticsAutoSyncOptions<
  TAccount extends AutoSyncAccount,
> {
  accounts: readonly TAccount[];
  enqueueRefresh: (
    targets: TAccount[],
    options: { silent: boolean },
  ) => Promise<void> | void;
  isSuccess: boolean;
}

/**
 * Automatically enqueues a silent statistics refresh for stale active accounts
 * once the statistics query succeeds.
 */
export function useSocialPostStatisticsAutoSync<
  TAccount extends AutoSyncAccount,
>({
  accounts,
  enqueueRefresh,
  isSuccess,
}: UseSocialPostStatisticsAutoSyncOptions<TAccount>): void {
  const autoRequestedIdsRef = useRef(new Set<string>());
  const requestRefresh = useEffectEvent((targets: TAccount[]) => {
    void enqueueRefresh(targets, { silent: true });
  });

  useEffect(() => {
    if (!isSuccess) return;
    for (const account of accounts) {
      if (!account.sync?.mayAutoRequest)
        autoRequestedIdsRef.current.delete(account.id);
    }
    const stale = accounts.filter(
      (account) =>
        account.status === "active" &&
        account.sync?.mayAutoRequest &&
        !autoRequestedIdsRef.current.has(account.id),
    );
    if (stale.length === 0) return;
    for (const account of stale) autoRequestedIdsRef.current.add(account.id);
    requestRefresh(stale);
  }, [accounts, isSuccess]);
}
