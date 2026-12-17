import { Check } from "lucide-react";
import { useState } from "react";
import { ct } from "../../cmo/text.ts";
import {
  CmoButton,
  Count,
  Panel,
  SectionHead,
  TextButton,
} from "../../cmo/ui.tsx";
import type { ViewContext } from "../../shell/BrandedShell.tsx";
import { isUnderBase } from "../../shell/links.ts";
import { formatDay } from "../../shell/text.ts";
import { BrandMark } from "../social-posts/provider-icons.tsx";
import {
  type CmoToday,
  hiringSteps,
  monthLine,
  type Need,
  needsYou,
  stageHeadline,
} from "./today.ts";

/**
 * A network's light fill under a Neutral 950 mark, the same in both themes
 * (design-system.md, Network fills); grey for one CMO has none for.
 */
const NET_FILL: Record<string, string> = {
  linkedin: "bg-net-linkedin",
  x: "bg-net-x",
  twitter: "bg-net-x",
  facebook: "bg-net-facebook",
  instagram: "bg-net-instagram",
  youtube: "bg-net-youtube",
  tiktok: "bg-net-tiktok",
  newsletter: "bg-net-newsletter",
};

const UP_NEXT_SHOWN = 5;

/** The host of a website, for the site chip ("entry.fyi"). */
function siteHost(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Cuso's Today as an agent shows it (CMO's Today page, design-system.md):
 * where he stands in one Dela headline, the hiring steps while he is hired,
 * what needs the owner, the month's count, what goes out next and the
 * channels. Nothing here approves (ADR 0077): each need opens its page in
 * CMO, and only under the app's base URL.
 */
export function Today({
  data,
  context,
}: {
  data: CmoToday;
  context: ViewContext;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const steps = hiringSteps(data);
  const needs = needsYou(data);
  const month = monthLine(data);
  const host = siteHost(data.websiteUrl);
  const base = context.webBaseUrl;
  const upNext = data.upNext.slice(0, UP_NEXT_SHOWN);
  const counts = [
    ["PUBLISHED", "today.month.published"],
    ["SCHEDULED", "today.month.scheduled"],
    ["NEEDS_APPROVAL", "today.month.waiting"],
  ] as const;

  const open = (path: string) => {
    if (!base) return;
    const url = new URL(path.replace(/^\//, ""), `${base.replace(/\/+$/, "")}/`)
      .href;
    if (!isUnderBase(url, base)) return;
    context.app.openLink({ url }).catch((error: unknown) =>
      context.app.sendLog({
        level: "warning",
        data: `ui/open-link failed: ${String(error)}`,
      }),
    );
  };

  const refresh = async () => {
    if (!context.refresh) return;
    setRefreshing(true);
    setRefreshFailed(!(await context.refresh()));
    setRefreshing(false);
  };

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <p className="text-muted flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
          <span>{ct("today.brand")}</span>
          <span aria-hidden="true">·</span>
          <span className="text-foreground">{data.businessName}</span>
          {host && (
            <span className="border-line inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5">
              <span
                aria-hidden="true"
                className="bg-ok border-line size-2 rounded-full border"
              />
              {host}
            </span>
          )}
        </p>
        <h1 className="font-display text-[1.75rem] leading-[1.875rem] font-normal tracking-(--tracking-heading)">
          {ct(stageHeadline(data))}
        </h1>
      </header>

      {steps.length > 0 && (
        <ol
          aria-label={ct("today.steps")}
          className="flex flex-wrap items-center gap-x-1 gap-y-2"
        >
          {steps.map(({ key, state }, index) => (
            <li
              key={key}
              aria-current={state === "current" ? "step" : undefined}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                state === "current"
                  ? "bg-primary text-primary-foreground border-line border"
                  : state === "done"
                    ? "text-foreground"
                    : "text-muted"
              }`}
            >
              {state === "done" ? (
                <Check aria-hidden="true" className="size-3.5" />
              ) : (
                <span className="tabular-nums">{index + 1}</span>
              )}
              {ct(`today.step.${key}`)}
            </li>
          ))}
        </ol>
      )}

      {needs.length > 0 && (
        <section aria-labelledby="today-needs" className="flex flex-col gap-2">
          <SectionHead id="today-needs" aside={<Count>{needs.length}</Count>}>
            {ct("today.needs.title")}
          </SectionHead>
          <ul className="border-line bg-surface flex flex-col rounded-md border">
            {needs.map((need, index) => (
              <NeedRow
                key={need.key}
                need={need}
                primary={index === 0}
                onOpen={base ? () => open(need.path) : undefined}
              />
            ))}
          </ul>
        </section>
      )}

      {month && (
        <Panel labelledBy="today-month">
          <SectionHead id="today-month">{ct("today.month.title")}</SectionHead>
          <p className="text-lg leading-6 font-light tabular-nums">
            {month.text}
          </p>
          {month.total !== undefined && month.total > 0 && (
            <div
              role="progressbar"
              aria-label={month.text}
              aria-valuemin={0}
              aria-valuemax={month.total}
              aria-valuenow={month.ready ?? 0}
              className="border-line h-2.5 overflow-hidden rounded-md border"
            >
              <div
                className="bg-ok border-line h-full border-r"
                style={{
                  width: `${Math.round(((month.ready ?? 0) / month.total) * 100)}%`,
                }}
              />
            </div>
          )}
          {month.note && <p className="text-muted text-xs">{month.note}</p>}
          {counts.some(([status]) => data.postCounts[status]) && (
            <p className="text-muted flex flex-wrap gap-x-3 text-xs tabular-nums">
              {counts.map(([status, key]) =>
                data.postCounts[status] ? (
                  <span key={status}>
                    {ct(key, { count: data.postCounts[status] })}
                  </span>
                ) : null,
              )}
            </p>
          )}
        </Panel>
      )}

      {upNext.length > 0 && (
        <section aria-labelledby="today-next" className="flex flex-col gap-2">
          <SectionHead id="today-next">{ct("today.upNext.title")}</SectionHead>
          <ul className="border-line divide-border flex flex-col divide-y rounded-md border">
            {upNext.map((item) => (
              <li key={item.id} className="flex items-start gap-3 p-3">
                <span
                  aria-hidden="true"
                  className={`${NET_FILL[item.channel] ?? "bg-surface"} border-line text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-md border`}
                >
                  <BrandMark provider={item.channel} className="size-4" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="line-clamp-2 text-sm font-medium">
                    {item.title}
                  </p>
                  <p className="text-muted text-xs tabular-nums">
                    {formatDay(item.date, context)} ·{" "}
                    {item.status === "scheduled"
                      ? ct("today.upNext.scheduled")
                      : item.status === "draft"
                        ? ct("today.upNext.draft")
                        : ct("today.upNext.idea")}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="today-channels" className="flex flex-col gap-2">
        <SectionHead id="today-channels">
          {ct("today.channels.title")}
        </SectionHead>
        {data.activeChannels.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {data.activeChannels.map((channel) => (
              <li
                key={`${channel.provider}-${channel.handle ?? channel.displayName ?? ""}`}
                className="border-border inline-flex h-8 items-center gap-2 rounded-md border px-3 text-[0.8125rem] font-medium"
              >
                <BrandMark provider={channel.provider} className="size-4" />
                {channel.handle
                  ? `@${channel.handle.replace(/^@/, "")}`
                  : (channel.displayName ?? channel.provider)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted text-sm">{ct("today.channels.none")}</p>
        )}
      </section>

      {(base || context.refresh) && (
        <footer className="flex flex-wrap items-center gap-3 pt-1">
          {base && (
            <CmoButton primary={needs.length === 0} onClick={() => open("/")}>
              {ct("today.open")}
            </CmoButton>
          )}
          {context.refresh && (
            <TextButton onClick={refresh} disabled={refreshing}>
              {refreshing ? ct("today.refreshing") : ct("today.refresh")}
            </TextButton>
          )}
          {refreshFailed && (
            <p role="status" className="text-muted text-xs">
              {ct("today.refreshFailed")}
            </p>
          )}
        </footer>
      )}
    </div>
  );
}

/**
 * One thing that waits (CMO's `needs-row`): a yellow mark, what and why, and
 * the button that opens it. The first row's button answers the view.
 */
function NeedRow({
  need,
  primary,
  onOpen,
}: {
  need: Need;
  primary: boolean;
  onOpen?: () => void;
}) {
  return (
    <li className="border-border flex flex-wrap items-center gap-3 border-b p-3 last:border-b-0">
      <span
        aria-hidden="true"
        className="bg-warn text-primary-foreground border-line flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold"
      >
        !
      </span>
      <span className="flex min-w-48 flex-1 flex-col">
        <b className="text-sm font-semibold">{need.title}</b>
        <span className="text-muted text-xs">{need.detail}</span>
      </span>
      {onOpen && (
        <CmoButton primary={primary} small={!primary} onClick={onOpen}>
          {need.action}
        </CmoButton>
      )}
    </li>
  );
}
