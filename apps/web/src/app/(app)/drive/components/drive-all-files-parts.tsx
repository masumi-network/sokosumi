"use client";

import { FolderOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { PageEmpty } from "@/components/common/page-empty";
import { Button } from "@/components/ui/button";

/** `undefined` renders in place; `null` waits for a header not mounted yet. */
export function HeaderSlot({
  slot,
  children,
}: {
  slot: HTMLElement | null | undefined;
  children: ReactNode;
}) {
  if (slot === undefined) return children;
  return slot ? createPortal(children, slot) : null;
}

/** An All files list without rows: nothing filed yet, or nothing that matches. */
export function DriveAllFilesEmpty({
  browsing,
  firstUse,
  inFolder,
  query,
  filtered,
  onClearFilters,
  onClearSearch,
  actions,
}: {
  browsing: boolean;
  firstUse: boolean;
  inFolder: boolean;
  query: string;
  filtered: boolean;
  onClearFilters: () => void;
  onClearSearch: () => void;
  actions?: ReactNode;
}) {
  const t = useTranslations("App.Drive.Files");
  const tSearch = useTranslations("App.PageSearch");

  if (browsing) {
    return (
      <div
        data-files-empty=""
        data-files-first-use={firstUse ? "" : undefined}
        data-testid="drive-empty-actions"
      >
        <PageEmpty
          kind="first"
          icon={FolderOpen}
          title={inFolder ? t("folderEmptyTitle") : t("emptyTitle")}
          description={t("emptyDescription")}
          action={actions}
        />
      </div>
    );
  }
  return (
    <PageEmpty
      kind="none"
      title={filtered ? t("noMatchesTitle") : tSearch("noMatches")}
      description={
        filtered
          ? t("noMatchesDescription")
          : tSearch("noMatchesDescription", { query })
      }
      action={
        filtered ? (
          <Button variant="outline" onClick={onClearFilters}>
            {t("filterClear")}
          </Button>
        ) : (
          <Button variant="outline" onClick={onClearSearch}>
            {tSearch("clear")}
          </Button>
        )
      }
    />
  );
}

/** Named for what actually failed, with a retry that retries it. */
export function LabelsUnavailable({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("App.Drive.Files");
  return (
    <span className="text-muted-foreground flex items-center gap-2 text-xs">
      {t("labelsUnavailable")}
      <button
        type="button"
        className="underline underline-offset-2"
        onClick={onRetry}
      >
        {t("retry")}
      </button>
    </span>
  );
}
