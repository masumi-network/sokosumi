import { Skeleton } from "@/components/ui/skeleton";

export default function CalendarLoading() {
  return (
    <div className="space-y-3" aria-label="Loading calendar">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-140 w-full" />
    </div>
  );
}
