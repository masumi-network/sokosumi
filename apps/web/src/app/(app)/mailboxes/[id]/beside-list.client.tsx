"use client";

import { type ReactNode, useRef, useState, useTransition } from "react";

import { useLoadWhenVisible } from "@/hooks/effects/use-load-when-visible";
import type { loadThreadListAction } from "./load-thread-list.action";

/**
 * Only the browser knows whether the list has room, and reading it can take
 * several calls to Resend. So it loads once it is on screen, never while hidden.
 */
export function BesideList({
  mailboxId,
  renderedAt,
  load,
  loading,
}: {
  mailboxId: string;
  /** New with every refresh of the page, which reads the list again. */
  renderedAt: number;
  load: typeof loadThreadListAction;
  loading: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ at: number; list: ReactNode }>();
  const [, startLoading] = useTransition();
  useLoadWhenVisible(ref, {
    armed: loaded?.at !== renderedAt,
    boundaryKey: String(renderedAt),
    onVisible: () =>
      startLoading(async () => {
        const query = new URLSearchParams(window.location.search).get("list");
        const list = await load({
          mailboxId,
          query: query ?? "",
          // A failed read leaves what is there; the next refresh tries again.
        }).catch(() => loaded?.list ?? null);
        startLoading(() => setLoaded({ at: renderedAt, list }));
      }),
  });
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-4">
      {loaded ? loaded.list : loading}
    </div>
  );
}
