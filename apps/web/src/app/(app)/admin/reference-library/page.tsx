import type {
  AdminReferenceImageSummary,
  ReferenceImageReviewStatusCounts,
} from "@sokosumi/core-client";
import type { Metadata } from "next";
import { unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

import { ReferenceLibraryGrid } from "@/components/admin/reference-library/reference-library-grid";
import { ReferenceLibraryViewSwitch } from "@/components/admin/reference-library/reference-library-view-switch";
import { ReferenceReviewDeck } from "@/components/admin/reference-library/reference-review-deck";
import { loadReferenceLibrarySearchParams } from "@/components/admin/reference-library/search-params";
import { requireAdminSession } from "@/lib/auth/admin-access";
import { adminReferenceLibraryService } from "@/lib/services/admin-reference-library.service";

export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Admin.ReferenceLibrary");
  return { title: t("title"), description: t("description") };
}

const DEFAULT_QUEUE = [1, 2, 3];

function sumCounts(
  rows: ReferenceImageReviewStatusCounts[],
): ReferenceImageReviewStatusCounts {
  return rows.reduce(
    (sum, row) => ({
      PENDING: sum.PENDING + row.PENDING,
      KEPT: sum.KEPT + row.KEPT,
      UNSURE: sum.UNSURE + row.UNSURE,
      REMOVED: sum.REMOVED + row.REMOVED,
    }),
    { PENDING: 0, KEPT: 0, UNSURE: 0, REMOVED: 0 },
  );
}

/** Counts by status for one priority, or for the given priorities. */
function countsFor(
  summary: AdminReferenceImageSummary,
  priorities: number[],
): ReferenceImageReviewStatusCounts {
  return sumCounts(
    summary.byPriority
      .filter((row) => priorities.includes(row.priority))
      .map((row) => row.counts),
  );
}

interface AdminReferenceLibraryPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AdminReferenceLibraryPage({
  searchParams,
}: AdminReferenceLibraryPageProps) {
  const [, t, { view, status, priority, kind, cursor }] = await Promise.all([
    requireAdminSession(),
    getTranslations("App.Admin.ReferenceLibrary"),
    loadReferenceLibrarySearchParams(searchParams),
  ]);
  const filters = {
    ...(priority ? { priority } : {}),
    ...(kind ? { kind } : {}),
  };

  let content: ReactNode;
  try {
    if (view === "review") {
      const [cards, summary] = await Promise.all([
        adminReferenceLibraryService.claim({
          limit: 20,
          ...(priority ? { priorities: [priority] } : {}),
          ...(kind ? { kind } : {}),
        }),
        adminReferenceLibraryService.summary(),
      ]);
      const counts = countsFor(summary, priority ? [priority] : DEFAULT_QUEUE);
      const total =
        counts.PENDING + counts.KEPT + counts.UNSURE + counts.REMOVED;
      content = (
        <ReferenceReviewDeck
          key={`${priority ?? ""}|${kind ?? ""}`}
          initialCards={cards}
          priority={priority}
          kind={kind}
          progress={{ reviewed: total - counts.PENDING, total }}
        />
      );
    } else {
      const [page, summary] = await Promise.all([
        adminReferenceLibraryService.list({
          status,
          limit: 24,
          ...filters,
          ...(cursor ? { cursor } : {}),
        }),
        adminReferenceLibraryService.summary(),
      ]);
      content = (
        <ReferenceLibraryGrid
          status={status}
          priority={priority}
          kind={kind}
          cursor={cursor}
          images={page.images}
          total={page.total}
          nextCursor={page.nextCursor}
          counts={priority ? countsFor(summary, [priority]) : summary.byStatus}
        />
      );
    }
  } catch (error) {
    unstable_rethrow(error);
    content = <p className="text-destructive text-sm">{t("loadFailed")}</p>;
  }

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-4 px-4 py-2">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("title")}
            </h1>
            <p className="text-muted-foreground text-sm">{t("description")}</p>
          </div>
          <ReferenceLibraryViewSwitch />
        </header>
        {content}
      </div>
    </div>
  );
}
