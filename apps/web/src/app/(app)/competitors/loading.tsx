import { getTranslations } from "next-intl/server";

import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** One white item with its lines, like the loaded page's rows. */
function Bones({ lines }: { lines: string[] }) {
  return (
    <div className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-2 px-4 py-3")}>
      {lines.map((width) => (
        <Skeleton className={cn("h-4", width)} key={width} />
      ))}
    </div>
  );
}

const FINDING = ["w-1/3", "w-3/4", "w-1/2"];
const COMPETITOR = ["w-1/2", "w-2/3"];

export default async function CompetitorsLoading() {
  const t = await getTranslations("App.Competitors");

  return (
    <WorkspacePageShell title={t("title")}>
      <div aria-busy="true" aria-live="polite" role="status">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton aria-hidden className="mb-4 h-16 w-full rounded-xl" />
        <div aria-hidden className="grid items-start gap-4 xl:grid-cols-3">
          <div
            className={cn(HOLDER_CLASS, "flex flex-col gap-2 xl:col-span-2")}
          >
            <Bones lines={FINDING} />
            <Bones lines={FINDING} />
            <Bones lines={FINDING} />
          </div>
          <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
            <Bones lines={COMPETITOR} />
            <Bones lines={COMPETITOR} />
            <Bones lines={COMPETITOR} />
          </div>
        </div>
      </div>
    </WorkspacePageShell>
  );
}
