import { unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { coreClient } from "@/lib/clients/core.client";

export async function CmoReviewSummary() {
  const t = await getTranslations("App.Admin.CmoReview");
  try {
    const queue = await coreClient.listAdminCmoReviewQueue({ limit: 1 });
    return (
      <div className="flex flex-wrap gap-2">
        <Badge variant={queue.dueSoonCount > 0 ? "default" : "secondary"}>
          {queue.dueSoonCount > 0
            ? t("dueSoonCount", { count: queue.dueSoonCount })
            : t("allCaughtUpBadge")}
        </Badge>
        {queue.laterCount > 0 && (
          <Badge variant="outline">
            {t("laterCount", { count: queue.laterCount })}
          </Badge>
        )}
        {queue.humanCalls.length > 0 && (
          <Badge variant="outline">
            {t("humanCalls.count", { count: queue.humanCalls.length })}
          </Badge>
        )}
      </div>
    );
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
