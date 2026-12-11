"use client";

import { getExtensionFromUrl } from "@sokosumi/utils";
import { FileText, Table2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { ShortTimeAgo } from "@/components/short-time-ago";
import { FileTypeIcon } from "@/components/ui/file-icon";
import {
  type RecentOpenKind,
  recentOpenHref,
  useRecentOpens,
} from "@/hooks/use-recent-opens";
import { useScopedQuery } from "@/queries/scoped-queries";

import {
  joinTitles,
  recentOpenKey,
  titleRecentOpens,
} from "./home-continue-titles";
import { HomeRow } from "./home-row";

const KIND_ICON = { document: FileText, table: Table2 } as const;
/**
 * The Documents, Tables and files the reader opened last on this device, so
 * Home is one click from yesterday's work. Hidden until they open one.
 */
export function HomeContinue({
  userId,
  organizationId,
  now,
}: {
  userId: string;
  organizationId: string | null;
  now: Date;
}) {
  const t = useTranslations("App.Chat.Landing.SokoBotHome");
  const format = useFormatter();
  const stored = useRecentOpens({ userId, organizationId });
  const titled = useScopedQuery({
    scope: { userId, organizationId },
    queryKey: ["home-recent-opens", stored.map(recentOpenKey)],
    queryFn: ({ signal }) => titleRecentOpens(stored, organizationId, signal),
    enabled: stored.length > 0,
    // Every visit reads access afresh: a cached title the reader may have
    // lost is never shown, even while the refetch runs.
    staleTime: 0,
  });
  // Titles are cached; open times come from the live log.
  const opens =
    titled.data && titled.isFetchedAfterMount
      ? joinTitles(stored, titled.data)
      : [];
  if (opens.length === 0) return null;
  const kindLabel = (kind: RecentOpenKind) => t(`continueKind.${kind}`);

  return (
    <section aria-labelledby="soko-bot-home-continue">
      <h2
        id="soko-bot-home-continue"
        className="text-foreground px-3 pb-2 text-sm font-medium"
      >
        {t("continue")}
      </h2>
      <ul className="flex flex-col">
        {opens.map((open) => {
          const at = new Date(open.openedAt);
          return (
            <HomeRow
              key={recentOpenKey(open)}
              href={recentOpenHref(open)}
              icon={
                open.kind === "file" ? (
                  // The same file-type icon as Files Recents.
                  <span aria-hidden className="size-4 shrink-0">
                    <FileTypeIcon
                      extension={getExtensionFromUrl(open.name) || "file"}
                    />
                  </span>
                ) : (
                  <KindIcon kind={open.kind} />
                )
              }
              title={open.name}
              meta={kindLabel(open.kind)}
              time={
                <time
                  dateTime={open.openedAt}
                  title={format.dateTime(at, "dateTimeMedium")}
                  className="text-muted-foreground shrink-0 text-end text-sm whitespace-nowrap tabular-nums"
                >
                  <ShortTimeAgo at={at} now={now} />
                </time>
              }
              open={t("open")}
            />
          );
        })}
      </ul>
    </section>
  );
}

function KindIcon({ kind }: { kind: keyof typeof KIND_ICON }) {
  const Icon = KIND_ICON[kind];
  return <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />;
}
