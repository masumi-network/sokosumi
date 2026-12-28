import { LIST_MOBILE_CREATE_FAB_CLEARANCE } from "@/app/components/mobile-create-fab-geometry";
import { PROJECTS_PAGE_SHELL_CLASS } from "@/app/projects/constants";
import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";
import { cn } from "@/lib/utils";

/**
 * Sync Instant Nav shell for `/projects`.
 * Mirrors `ProjectsView` chrome so the Instant swap stays stable.
 * No user-facing copy (locale flash).
 */
export function ProjectsPageSkeleton() {
  return (
    <div
      data-testid="projects-loading"
      className={cn(
        PROJECTS_PAGE_SHELL_CLASS,
        LIST_MOBILE_CREATE_FAB_CLEARANCE,
      )}
    >
      <PageHeaderSkeleton action search tabs />
      <ListTableSkeleton />
    </div>
  );
}
