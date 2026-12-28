import { AGENT_TILE_GRID_CLASS } from "@/components/agents/directory/agent-tile";
import { AGENTS_PAGE_CLASS } from "@/components/agents/directory/agents-page-classes";
import { PageHeaderSkeleton } from "@/components/list-page-skeleton";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";

export default function AgentsLoading() {
  return (
    <>
      <PageHeaderSkeleton search />
      <div className={AGENTS_PAGE_CLASS}>
        {Array.from({ length: 3 }, (_, section) => (
          <div key={section} className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <Skeleton className="h-6 w-40" />
              <Skeleton className="h-4 w-64" />
            </div>
            <div className={HOLDER_CLASS}>
              <div className={AGENT_TILE_GRID_CLASS}>
                {Array.from({ length: 3 }, (_, index) => (
                  <Skeleton key={index} className="h-32 w-full rounded-lg" />
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
