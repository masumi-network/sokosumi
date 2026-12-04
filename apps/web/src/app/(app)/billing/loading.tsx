import { getTranslations } from "next-intl/server";

import { BillingLoadingStatus } from "@/components/billing/billing-loading-status";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Bones for the balance card, the tabs and the three plan cards. */
export default async function BillingLoading() {
  const t = await getTranslations("App.Billing");

  return (
    <div className="min-h-full w-full">
      <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
        <div aria-hidden className="space-y-6">
          <div className="bg-card flex flex-wrap items-start justify-between gap-4 rounded-xl border p-6">
            <div className="space-y-2">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </div>
            <Skeleton className="h-9 w-44" />
          </div>
          {/* The tab strip sits on the panel, whose fill matches a bone's in
              light mode; the active tab's own fill keeps it visible. */}
          <Skeleton className="bg-background h-9 w-64" />
          <div className="grid gap-4 md:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="bg-card space-y-4 rounded-xl border p-6"
              >
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-10 w-20" />
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ))}
          </div>
        </div>
        {/* After the bones: sr-only takes no space, and as the first child it
            would still push the bones down by the stack's gap. */}
        <BillingLoadingStatus label={t("loading")} />
      </div>
    </div>
  );
}
