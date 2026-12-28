"use client";

import { AGENT_TILE_GRID_CLASS } from "@/components/agents/directory/agent-tile";
import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { useUiMessages } from "@/components/ui/use-ui-messages";

export function ConnectionsListSkeleton() {
  const tUi = useUiMessages();

  return (
    <section
      data-testid="connections-loading"
      aria-label={tUi("connections")}
      aria-busy="true"
      className="flex flex-col gap-3"
    >
      <PageHeaderSkeleton tabs search />
      <div className="flex flex-col gap-1">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-64" />
      </div>
      <div className={HOLDER_CLASS}>
        <div className={AGENT_TILE_GRID_CLASS}>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton
              key={i}
              data-testid="connections-loading-row"
              className="h-32 w-full rounded-lg"
            />
          ))}
        </div>
      </div>
    </section>
  );
}
