"use client";

import { Loader2, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, Suspense, useCallback, useState } from "react";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useSession } from "@/lib/auth/auth.client";
import { type Work, workId, workLink } from "./activity-model";
import { ActivityContext, forget, track, useActivities } from "./use-activity";
import { useActivityStatus } from "./use-activity-status";

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { data: session, isPending, error } = useSession();
  const network = useCoreNetwork();
  const userId = session?.user.id;
  const organizationId = session?.session.activeOrganizationId ?? null;
  const scope =
    userId && !isPending && !error
      ? JSON.stringify(["work.v1", network, userId, organizationId])
      : null;
  const items = useActivities(scope);
  const register = useCallback(
    (work: Work) => {
      if (scope) track(scope, work);
    },
    [scope],
  );
  return (
    <ActivityContext value={register}>
      {children}
      {scope && userId && items.length ? (
        <Suspense fallback={null}>
          <ActivityWidget
            key={scope}
            items={items}
            scope={scope}
            userId={userId}
            organizationId={organizationId}
          />
        </Suspense>
      ) : null}
    </ActivityContext>
  );
}

function ActivityWidget(props: Parameters<typeof useActivityStatus>[0]) {
  const { visible, updates } = useActivityStatus(props);
  const t = useTranslations("App.Activity");
  const format = useFormatter();
  const [expanded, setExpanded] = useState(false);
  const { scope } = props;
  if (!visible.length) return null;
  return (
    <aside className="fixed end-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 max-w-[calc(100vw-2rem)] rounded-xl border bg-popover text-popover-foreground shadow-sm md:end-6 md:bottom-[var(--toast-bottom-offset,1.5rem)]">
      <div className="app-scrollbar max-h-[35dvh] overflow-y-auto overscroll-contain">
        {visible.slice(0, expanded ? visible.length : 1).map((work) => {
          const id = workId(work);
          const update = updates[id];
          const percent =
            update?.state === "running" ? update.percent : undefined;
          const name = t(work.kind);
          // Two jobs of one kind differ by their site and by when they started.
          const started = [
            update?.site,
            t("startedAt", {
              time: format.dateTime(new Date(work.started), "time"),
            }),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div key={id} className="flex items-center gap-1 px-2">
              <Link
                href={workLink(work)}
                className="hover:bg-accent flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm"
                prefetch={false}
              >
                <Loader2
                  className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground text-xs wrap-anywhere tabular-nums">
                    {started}
                  </span>
                </span>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {percent !== undefined
                    ? percent + "%"
                    : update?.state === "waiting"
                      ? t("waiting")
                      : update?.state === "queued"
                        ? t("queued")
                        : update
                          ? t("running")
                          : null}
                </span>
              </Link>
              <button
                className="hit-area hover:bg-accent ms-auto flex size-9 shrink-0 items-center justify-center rounded-full"
                aria-label={t("dismiss", { name: `${name}, ${started}` })}
                type="button"
                onClick={() => forget(scope, id)}
              >
                <X aria-hidden className="size-4" />
              </button>
            </div>
          );
        })}
      </div>
      {visible.length > 1 ? (
        <button
          className="w-full border-t py-2 text-xs hover:bg-accent"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t("less") : t("more", { count: visible.length - 1 })}
        </button>
      ) : null}
    </aside>
  );
}
