import type { AdminCmoReviewQueueResponse } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { CmoReviewDeck } from "@/components/admin/cmo-review/cmo-review-deck";
import { requireAdminSession } from "@/lib/auth/admin-access";
import { coreClient } from "@/lib/clients/core.client";

export const instant = false;

export const metadata: Metadata = {
  title: "CMO Review Queue",
  description:
    "Alexa-In-The-Loop human quality review queue for upcoming CMO social posts",
};

export default async function AdminCmoReviewPage() {
  const [, t] = await Promise.all([
    requireAdminSession(),
    getTranslations("App.Admin.CmoReview"),
  ]);

  let queue: AdminCmoReviewQueueResponse | null = null;
  try {
    queue = await coreClient.listAdminCmoReviewQueue({ limit: 50 });
  } catch (error) {
    unstable_rethrow(error);
    queue = null;
  }

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 px-4 py-2">
        {queue ? (
          <CmoReviewDeck initialQueue={queue} />
        ) : (
          <p className="text-destructive text-sm">{t("loadFailed")}</p>
        )}
      </div>
    </div>
  );
}
