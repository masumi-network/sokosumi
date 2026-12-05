"use client";
import type { Company } from "@sokosumi/core-client";
import {
  ArrowUpRight,
  Building2,
  CalendarOff,
  Landmark,
  LockKeyhole,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import {
  awayOn,
  isFreshCompany,
  personNameOf,
  profileCompleteness,
  roundMath,
  upcomingLeave,
} from "../company-view";

function OverviewCard({
  icon: Icon,
  title,
  lead,
  href,
  linkLabel,
  children,
}: {
  icon: typeof Users;
  title: string;
  /** The one fact the card is for, large. */
  lead: string;
  href: string;
  linkLabel: string;
  children?: ReactNode;
}) {
  return (
    <Card className="flex flex-col">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Icon aria-hidden className="text-muted-foreground size-4" />
          {title}
        </CardTitle>
        <CardDescription className="text-foreground text-2xl font-semibold tracking-tight tabular-nums">
          {lead}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-between gap-3 text-sm">
        <div className="text-muted-foreground grid gap-1">{children}</div>
        <Button asChild variant="outline" size="sm" className="self-start">
          <Link href={href}>
            {linkLabel}
            <ArrowUpRight aria-hidden className="size-4" />
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

/** The overview's cards: one fact each, and the way into its page. */
export function OverviewCards({
  company,
  viewerUserId,
}: {
  company: Company;
  viewerUserId: string;
}) {
  const t = useTranslations("App.Company.overview");
  const tProfile = useTranslations("App.Company.profile.fields");
  const format = useFormatter();
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const away = awayOn(company, today);
  const next = upcomingLeave(company.leave, today).slice(0, 3);
  const me = company.people.find((person) => person.userId === viewerUserId);
  const round =
    company.rounds.find((candidate) => candidate.status === "OPEN") ??
    company.rounds[0] ??
    null;
  const priced = round ? roundMath(round.targetUsd, round.preMoneyUsd) : null;
  const { profile } = company.profile;
  const completeness = profileCompleteness(profile);
  const usd = (value: number) =>
    format.number(value, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    });
  const date = (value: string) =>
    format.dateTime(new Date(`${value}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  if (company.access.manage && isFreshCompany(company)) {
    const steps: { key: string; href: string; done: boolean }[] = [
      { key: "profile", href: "/company/profile", done: false },
      { key: "room", href: "/company/data-rooms", done: false },
      { key: "round", href: "/company/fundraising", done: false },
    ];
    return (
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        <p className="text-muted-foreground px-1 pt-1 text-sm">
          {t("firstSteps")}
        </p>
        <ol className="flex flex-col gap-2">
          {steps.map((step, index) => (
            <li key={step.key}>
              <Link
                href={step.href}
                className="bg-background border-border hover:bg-accent focus-visible:ring-ring flex min-h-14 items-center gap-3 rounded-lg border px-3 py-2 outline-none transition-colors focus-visible:ring-2"
              >
                <span className="bg-quinary text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums">
                  {index + 1}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm font-medium">
                    {t(`steps.${step.key}.title`)}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {t(`steps.${step.key}.body`)}
                  </span>
                </span>
                <ArrowUpRight
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
              </Link>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <div
      className={cn(
        HOLDER_CLASS,
        "grid gap-2 p-2 md:grid-cols-2 xl:grid-cols-3",
      )}
    >
      <OverviewCard
        icon={Users}
        title={t("team")}
        lead={t("people", { count: company.people.length })}
        href="/company/team"
        linkLabel={t("openTeam")}
      >
        <span>
          {away.length === 0
            ? t("nobodyAway")
            : t("awayToday", { names: away.map((p) => p.name).join(", ") })}
        </span>
      </OverviewCard>

      <OverviewCard
        icon={CalendarOff}
        title={t("holidays")}
        lead={
          me?.remainingDays !== null && me?.remainingDays !== undefined
            ? t("daysLeft", { count: me.remainingDays })
            : t("leaveRecords", { count: company.leave.length })
        }
        href="/company/holidays"
        linkLabel={t("openHolidays")}
      >
        {next.length === 0 ? (
          <span>{t("nothingPlanned")}</span>
        ) : (
          next.map((row) => (
            <span key={row.id} className="truncate">
              {personNameOf(company.people, row.personId)} · {date(row.from)}
              {row.from !== row.to ? ` – ${date(row.to)}` : ""}
            </span>
          ))
        )}
      </OverviewCard>

      {company.access.manage ? (
        <>
          <OverviewCard
            icon={Landmark}
            title={t("fundraising")}
            lead={round ? round.name : t("noRound")}
            href="/company/fundraising"
            linkLabel={t("openFundraising")}
          >
            {round ? (
              <span>
                {t(`status.${round.status}`)}
                {round.targetUsd !== null
                  ? ` · ${t("target", { amount: usd(round.targetUsd) })}`
                  : ""}
                {priced
                  ? ` · ${t("sold", {
                      sold: format.number(priced.sold, {
                        style: "percent",
                        maximumFractionDigits: 1,
                      }),
                    })}`
                  : ""}
              </span>
            ) : null}
            <span>
              {company.committedUsd === null
                ? t("committedNotTracked")
                : t("committed", { amount: usd(company.committedUsd) })}
            </span>
          </OverviewCard>

          <OverviewCard
            icon={LockKeyhole}
            title={t("dataRooms")}
            lead={t("rooms", { count: company.rooms.length })}
            href="/company/data-rooms"
            linkLabel={t("openDataRooms")}
          >
            {company.rooms.slice(0, 3).map((room) => (
              <span key={room.id} className="flex min-w-0 flex-col">
                <Link
                  href={`/company/data-rooms/${encodeURIComponent(room.id)}`}
                  className="text-foreground truncate underline-offset-4 hover:underline"
                >
                  {room.title}
                </Link>
                <span className="truncate text-xs">
                  {[
                    room.lastVisitAt
                      ? t("lastVisit", {
                          when: format.relativeTime(
                            new Date(room.lastVisitAt),
                            now,
                          ),
                        })
                      : t("noVisit"),
                    t("views7d", { count: room.viewsLast7Days }),
                    room.openQuestions > 0
                      ? t("openQuestions", { count: room.openQuestions })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            ))}
            {company.rooms.length === 0 ? <span>{t("noRooms")}</span> : null}
          </OverviewCard>

          <OverviewCard
            icon={Building2}
            title={t("profile")}
            lead={profile?.legal.legalName ?? t("noProfile")}
            href="/company/profile"
            linkLabel={t("openProfile")}
          >
            <span>
              {t("completeness", {
                filled: completeness.filled,
                total: completeness.total,
              })}
            </span>
            {completeness.missing.length > 0 ? (
              <span className="truncate">
                {t("missing", {
                  facts: completeness.missing
                    .slice(0, 3)
                    .map((fact) => tProfile(fact))
                    .join(", "),
                })}
              </span>
            ) : null}
            {company.profile.source === "room" ? (
              <span>{t("draftFromRoom")}</span>
            ) : null}
          </OverviewCard>
        </>
      ) : null}
    </div>
  );
}
