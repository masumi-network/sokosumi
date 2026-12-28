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
        <Badge variant={queue.totalPending > 0 ? "default" : "secondary"}>
          {queue.totalPending > 0
            ? t("pendingCount", { count: queue.totalPending })
            : t("allCaughtUpBadge")}
        </Badge>
      </div>
    );
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
