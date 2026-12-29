"use client";

import type {
  AdminCmoReviewHistoryEntry,
  AdminCmoReviewMediaItem,
} from "@sokosumi/core-client";
import { Bot, User } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

type HistoryMedia = Pick<AdminCmoReviewMediaItem, "url" | "kind">;

function MediaRow({ label, media }: { label: string; media: HistoryMedia[] }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-muted-foreground text-2xs font-medium">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {media.map((item, index) =>
          item.kind === "video" ? (
            <video
              key={`${item.url}-${index}`}
              src={`${item.url}#t=0.5`}
              preload="metadata"
              muted
              playsInline
              className="border-border bg-muted size-16 rounded border object-cover"
            />
          ) : (
            <img
              key={`${item.url}-${index}`}
              src={item.url}
              alt=""
              className="border-border bg-muted size-16 rounded border object-cover"
            />
          ),
        )}
      </div>
    </div>
  );
}

/** What reviewers already did to a post, newest first, with the words and media it changed. */
export function CmoReviewHistory({
  history,
}: {
  history: AdminCmoReviewHistoryEntry[];
}) {
  const t = useTranslations("App.Admin.CmoReview.history");
  const formatter = useFormatter();
  if (history.length === 0) return null;

  return (
    <section
      aria-label={t("title")}
      className="border-border space-y-3 rounded-lg border p-3"
    >
      <h3 className="text-sm font-medium">{t("title")}</h3>
      <ol className="space-y-3">
        {[...history].reverse().map((entry) => (
          <li key={`${entry.at}-${entry.action}`} className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="text-2xs gap-1">
                {entry.by.kind === "agent" ? (
                  <Bot className="size-3" aria-hidden />
                ) : (
                  <User className="size-3" aria-hidden />
                )}
                {entry.by.kind === "agent" ? t("agent") : t("person")}
              </Badge>
              <span className="font-medium">
                {t(`actions.${entry.action}`, { name: entry.by.name })}
              </span>
              {entry.pieceKind && (
                <span className="text-muted-foreground text-xs">
                  {t("madeInto", { kind: entry.pieceKind })}
                </span>
              )}
              <span className="text-muted-foreground text-xs">
                {formatter.dateTime(new Date(entry.at), "dateTime")}
              </span>
            </div>
            {entry.reason && (
              <p className="text-muted-foreground text-xs">
                {t("reason", { reason: entry.reason })}
              </p>
            )}
            {entry.textBefore !== undefined &&
              entry.textAfter !== undefined &&
              entry.textBefore !== entry.textAfter && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <p className="text-muted-foreground text-2xs font-medium">
                      {t("before")}
                    </p>
                    <p className="bg-muted text-muted-foreground rounded p-2 text-xs whitespace-pre-wrap line-through decoration-1">
                      {entry.textBefore}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-muted-foreground text-2xs font-medium">
                      {t("after")}
                    </p>
                    <p className="bg-muted rounded p-2 text-xs whitespace-pre-wrap">
                      {entry.textAfter}
                    </p>
                  </div>
                </div>
              )}
            {entry.textBefore !== undefined &&
              entry.textAfter === undefined && (
                <div className="space-y-1">
                  <p className="text-muted-foreground text-2xs font-medium">
                    {t("before")}
                  </p>
                  <p className="bg-muted text-muted-foreground rounded p-2 text-xs whitespace-pre-wrap">
                    {entry.textBefore}
                  </p>
                </div>
              )}
            {Boolean(entry.mediaBefore?.length || entry.mediaAfter?.length) && (
              <div className="flex flex-wrap gap-4">
                {entry.mediaBefore && entry.mediaBefore.length > 0 && (
                  <MediaRow
                    label={t("mediaBefore")}
                    media={entry.mediaBefore}
                  />
                )}
                {entry.mediaAfter && entry.mediaAfter.length > 0 && (
                  <MediaRow label={t("mediaAfter")} media={entry.mediaAfter} />
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
