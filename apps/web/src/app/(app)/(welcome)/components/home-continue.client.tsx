"use client";

import { File, FileText, Table2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { ShortTimeAgo } from "@/components/short-time-ago";
import {
  type RecentOpenKind,
  recentOpenHref,
  useRecentOpens,
} from "@/hooks/use-recent-opens";

import { HomeRow } from "./home-row";

const KIND_ICON = { document: FileText, table: Table2, file: File } as const;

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
  const opens = useRecentOpens({ userId, organizationId });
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
          const Icon = KIND_ICON[open.kind];
          const at = new Date(open.openedAt);
          return (
            <HomeRow
              key={`${open.kind}:${open.id}`}
              href={recentOpenHref(open)}
              icon={
                <Icon
                  role="img"
                  aria-label={kindLabel(open.kind)}
                  className="text-muted-foreground size-4 shrink-0"
                />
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
