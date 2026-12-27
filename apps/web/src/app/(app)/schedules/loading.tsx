import {
  ListTableSkeleton,
  PageHeaderSkeleton,
} from "@/components/list-page-skeleton";

/** Sync shell only — no cookies/`connection()` (Instant Nav). */
export default function SchedulesLoading() {
  return (
    <div className="w-full pb-6" aria-busy>
      <PageHeaderSkeleton tabs search action />
      <ListTableSkeleton rows={12} />
    </div>
  );
}
