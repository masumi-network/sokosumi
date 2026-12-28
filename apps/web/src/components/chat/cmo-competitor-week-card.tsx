"use client";

import type { CmoCompetitorWeek } from "@sokosumi/utils";
import { ArrowUpRight, ExternalLink, Globe } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { cmoProjectUrl } from "@/components/cmo-project-banner";
import { Badge } from "@/components/ui/badge";
import { useCmoRoomContext } from "./cmo-room-context";

/**
 * Competitor week digest card matching `apps/cmo`'s `CompetitorWeekCard`:
 * lists each competitor move with its clickable source, highlighting major
 * moves with what they mean for the brand and the suggested response.
 */
export function CmoCompetitorWeekCard({ week }: { week: CmoCompetitorWeek }) {
  const t = useTranslations("Components.ChatResults.cmoCompetitorWeek");
  const cmoRoom = useCmoRoomContext();
  const cmoHref = cmoRoom?.projectId
    ? cmoProjectUrl(cmoRoom.projectId, "competitors")
    : null;

  return (
    <article
      data-testid="cmo-competitor-week-card"
      className="bg-background my-1 w-full min-w-0 max-w-xl rounded-xl border"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Globe
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="text-foreground text-xs font-semibold">
            {t("title")}
          </span>
        </div>
        <Badge variant="muted" className="tabular-nums">
          {week.checkDay}
        </Badge>
      </div>

      <ul className="divide-y px-4">
        {week.moves.map((move, index) => (
          <li
            key={`${move.competitor}:${move.text}:${index}`}
            className="space-y-2 py-3 text-sm"
          >
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <Badge variant="secondary" className="shrink-0">
                {move.competitor}
              </Badge>
              <span className="text-foreground min-w-0 flex-1 wrap-break-word">
                {move.text}
                {move.source ? (
                  <>
                    {" "}
                    <a
                      href={move.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-0.5 rounded-sm text-xs underline underline-offset-2 outline-none focus-visible:ring-2"
                    >
                      {move.source.label}
                      <ArrowUpRight aria-hidden className="size-3" />
                    </a>
                  </>
                ) : null}
              </span>
            </div>

            {move.big && move.meaning && move.move ? (
              <div className="bg-card-background space-y-1.5 rounded-lg px-3 py-2.5 text-xs">
                <p className="text-foreground wrap-break-word">
                  <strong className="font-semibold">{t("meaningLabel")}</strong>{" "}
                  {move.meaning}
                </p>
                <p className="text-foreground wrap-break-word">
                  <strong className="font-semibold">{t("moveLabel")}</strong>{" "}
                  {move.move}
                </p>
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      <div className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
        <span>{t("footerNote")}</span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          {cmoHref ? (
            <a
              href={cmoHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
            >
              {t("openCmo")}
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          ) : null}
          <Link
            href="/competitors"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm outline-none hover:underline focus-visible:ring-2"
          >
            {t("seeAll")}
            <ArrowUpRight aria-hidden className="size-3.5" />
          </Link>
        </div>
      </div>
    </article>
  );
}
