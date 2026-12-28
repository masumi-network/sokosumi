import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useSocialPostStatisticsAutoSync } from "./use-social-post-statistics-auto-sync";

interface Account {
  id: string;
  status: string;
  sync?: { mayAutoRequest?: boolean } | null;
}

describe("useSocialPostStatisticsAutoSync", () => {
  it("enqueues silent refresh once per stale active account and clears tracking once mayAutoRequest turns false", () => {
    const enqueueRefresh = vi.fn(async () => {});
    const initialAccounts: Account[] = [
      { id: "acc-1", status: "active", sync: { mayAutoRequest: true } },
      { id: "acc-2", status: "pending", sync: { mayAutoRequest: true } },
    ];

    const { rerender } = renderHook(
      ({
        accounts,
        isSuccess,
        onRefresh,
      }: {
        accounts: Account[];
        isSuccess: boolean;
        onRefresh: typeof enqueueRefresh;
      }) =>
        useSocialPostStatisticsAutoSync({
          accounts,
          enqueueRefresh: onRefresh,
          isSuccess,
        }),
      {
        initialProps: {
          accounts: initialAccounts,
          isSuccess: false,
          onRefresh: enqueueRefresh,
        },
      },
    );

    expect(enqueueRefresh).not.toHaveBeenCalled();

    rerender({
      accounts: initialAccounts,
      isSuccess: true,
      onRefresh: enqueueRefresh,
    });
    expect(enqueueRefresh).toHaveBeenCalledTimes(1);
    expect(enqueueRefresh).toHaveBeenCalledWith([initialAccounts[0]], {
      silent: true,
    });

    // A fresh accounts array with the same already-requested account must not
    // enqueue a duplicate refresh.
    rerender({
      accounts: [
        { id: "acc-1", status: "active", sync: { mayAutoRequest: true } },
        { id: "acc-2", status: "pending", sync: { mayAutoRequest: true } },
      ],
      isSuccess: true,
      onRefresh: enqueueRefresh,
    });
    expect(enqueueRefresh).toHaveBeenCalledTimes(1);

    rerender({
      accounts: [
        { id: "acc-1", status: "active", sync: { mayAutoRequest: false } },
      ],
      isSuccess: true,
      onRefresh: enqueueRefresh,
    });
    expect(enqueueRefresh).toHaveBeenCalledTimes(1);

    // An unrelated callback identity change uses the latest callback on the
    // next trigger without triggering an extra refresh on its own.
    const nextEnqueueRefresh = vi.fn(async () => {});
    const refreshed: Account[] = [
      { id: "acc-1", status: "active", sync: { mayAutoRequest: true } },
    ];
    rerender({
      accounts: refreshed,
      isSuccess: true,
      onRefresh: nextEnqueueRefresh,
    });
    expect(enqueueRefresh).toHaveBeenCalledTimes(1);
    expect(nextEnqueueRefresh).toHaveBeenCalledTimes(1);
    expect(nextEnqueueRefresh).toHaveBeenLastCalledWith(refreshed, {
      silent: true,
    });

    // Changing only enqueueRefresh identity with the same accounts does not
    // re-enqueue.
    const thirdEnqueueRefresh = vi.fn(async () => {});
    rerender({
      accounts: refreshed,
      isSuccess: true,
      onRefresh: thirdEnqueueRefresh,
    });
    expect(thirdEnqueueRefresh).not.toHaveBeenCalled();
  });
});
