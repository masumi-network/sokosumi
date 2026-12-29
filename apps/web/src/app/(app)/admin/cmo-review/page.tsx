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

async function readOrNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}

export default async function AdminCmoReviewPage() {
  const [, t] = await Promise.all([
    requireAdminSession(),
    getTranslations("App.Admin.CmoReview"),
  ]);

  const [queue, stuck] = await Promise.all([
    readOrNull(() => coreClient.listAdminCmoReviewQueue({ limit: 50 })),
    readOrNull(() => coreClient.listAdminCmoReviewStuck()),
  ]);

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        {queue ? (
          <CmoReviewDeck initialQueue={queue} initialStuck={stuck} />
        ) : (
          <p className="text-destructive text-sm">{t("loadFailed")}</p>
        )}
      </div>
    </div>
  );
}
