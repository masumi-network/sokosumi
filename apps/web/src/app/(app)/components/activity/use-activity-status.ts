"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { useAbortControllers } from "@/hooks/effects/use-abort-controller";
import { useInterval } from "@/hooks/effects/use-interval";
import { useLatestRef } from "@/hooks/effects/use-latest-ref";
import {
  type Activity,
  expires,
  readActivity,
  shownHere,
  statusPath,
  type Update,
  workId,
  workLink,
} from "./activity-model";
import { forget } from "./use-activity";
export function useActivityStatus({
  items,
  scope,
  userId,
  organizationId,
}: {
  items: Activity[];
  scope: string;
  userId: string;
  organizationId: string | null;
}) {
  const t = useTranslations("App.Activity");
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const requests = useAbortControllers(scope);
  const [updates, setUpdates] = useState<Record<string, Update>>({});

  const visible = items.filter((work) => !shownHere(work, pathname, search));
  const current = useLatestRef({ scope, visible });
  const reads = useRef(new Set<string>());
  const ids = visible.map(workId).join(",");
  useInterval(
    () => {
      for (const work of items) if (expires(work)) forget(scope, workId(work));
      if (document.visibilityState === "hidden") return;
      for (const work of visible) {
        const path = statusPath(work);
        const key = scope + path;
        if (reads.current.has(key) || expires(work)) continue;
        reads.current.add(key);
        const controller = requests.create();
        void readActivity(work, userId, organizationId, controller.signal)
          .then((result) => {
            if (
              controller.signal.aborted ||
              !result ||
              current.current.scope !== scope
            )
              return;
            for (const entry of current.current.visible) {
              if (statusPath(entry) !== path) continue;
              const id = workId(entry);
              const next = result(id);
              if (!next) continue;
              if (
                next.state === "complete" ||
                next.state === "failed" ||
                next.state === "remove"
              ) {
                if (!forget(scope, id) || next.state === "remove") continue;
                const notify =
                  next.state === "complete" ? toast.success : toast.error;
                const name = [t(entry.kind), next.site]
                  .filter(Boolean)
                  .join(" · ");
                notify(t(next.state, { name }), {
                  id: "work-" + id,
                  action: {
                    label: t("open"),
                    onClick: () => router.push(workLink(entry)),
                  },
                });
              } else {
                setUpdates((last) => {
                  const previous = last[id];
                  if (previous?.state === "running" && next.state === "queued")
                    return last;
                  if (
                    previous?.state === "running" &&
                    previous.percent != null &&
                    next.state === "running" &&
                    previous.percent > (next.percent ?? -1)
                  )
                    return last;
                  return { ...last, [id]: next };
                });
              }
            }
          })
          .catch(() => {
            /* A temporarily unreadable job is still pending. */
          })
          .finally(() => {
            requests.release(controller);
            reads.current.delete(key);
          });
      }
    },
    items.length ? 20000 : null,
    { immediate: true, resetKey: scope + ids },
  );

  return { visible, updates };
}
