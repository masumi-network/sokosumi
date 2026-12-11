import { getTranslations } from "next-intl/server";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Placeholder rows per card: ad data, stand-up, billing. */
const CARD_ROWS = [
  ["ad-1", "ad-2"],
  ["standup-1", "standup-2", "standup-3", "standup-4"],
  ["billing-1", "billing-2"],
];

/** Route fallback for `/organization` and `/organizations/[slug]`: the settings page's header and cards. */
export async function OrganizationSettingsLoading() {
  const t = await getTranslations("App.Organizations.OrganizationDetail");
  return (
    <div className="min-h-full w-full">
      <div className={cn(HOLDER_CLASS, "space-y-6 p-3")}>
        {/* No aria-busy here: it can hold the announcement until the fallback unmounts. */}
        <span role="status" className="sr-only">
          {t("loading")}
        </span>
        <div aria-hidden className="flex items-center gap-3 px-1">
          <Skeleton className="bg-card size-10 rounded-xl" />
          <div className="space-y-2">
            <Skeleton className="bg-card h-5 w-40" />
            <Skeleton className="bg-card h-4 w-24" />
          </div>
        </div>
        {CARD_ROWS.map((rows) => (
          <Card key={rows[0]} aria-hidden>
            <CardHeader className="space-y-2">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-4 w-full max-w-md" />
            </CardHeader>
            <CardContent className="space-y-3">
              {rows.map((row) => (
                <Skeleton key={row} className="h-9 w-full" />
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
