import type { AdminCmoSpend } from "@sokosumi/core-client";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";

import { StatusBadge } from "@/components/soko-bot/status-badge";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

type BotSpend = AdminCmoSpend["bots"][number];

const MEDIA_CATEGORIES = [
  {
    key: "pictures",
    creditsOf: (bot: BotSpend) => bot.picturesCredits,
    usdOf: (bot: BotSpend) => bot.picturesUsd,
  },
  {
    key: "shortVideos",
    creditsOf: (bot: BotSpend) => bot.shortVideosCredits,
    usdOf: (bot: BotSpend) => bot.shortVideosUsd,
  },
  {
    key: "talkingVideos",
    creditsOf: (bot: BotSpend) => bot.talkingVideosCredits,
    usdOf: (bot: BotSpend) => bot.talkingVideosUsd,
  },
] as const;

function botTokens(bot: BotSpend): number {
  return bot.bySource.reduce(
    (sum, line) => sum + line.inputTokens + line.outputTokens,
    0,
  );
}

/** "exa/search" -> "Exa search"; model ids stay as they are. */
function sourceName(source: string, t: (key: string) => string): string {
  if (source === "exa/search") return t("exa");
  if (source === "web_search") return t("webSearch");
  return source;
}

type Translate = (
  key: string,
  values?: Record<string, string | number>,
) => string;

/**
 * What the save-time review found in Cuso's plans: how many saves it checked,
 * how many it sent back, and the latest problems, so a drift shows here
 * rather than in the owner's strategy.
 */
function PlanChecks({
  checks,
  t,
  when,
}: {
  checks: BotSpend["planChecks"];
  t: Translate;
  when: (at: string) => string;
}) {
  if (checks.checked === 0)
    return <span className="text-muted-foreground">{t("checksNone")}</span>;
  return (
    <div className="space-y-1">
      <p>{t("checked", { checked: checks.checked })}</p>
      {checks.withProblems > 0 ? (
        <p>{t("sentBack", { count: checks.withProblems })}</p>
      ) : null}
      {checks.drifted > 0 ? (
        <p className="text-destructive">
          {t("drifted", { count: checks.drifted })}
        </p>
      ) : null}
      {checks.unavailable > 0 ? (
        <p className="text-muted-foreground">
          {t("unavailable", { count: checks.unavailable })}
        </p>
      ) : null}
      {checks.last ? (
        <div className="text-muted-foreground">
          <p>{t("lastProblems", { at: when(checks.last.at) })}</p>
          <ul className="list-disc pl-4">
            {checks.last.problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Spend per CMO bot (Cuso) for a period: all-in USD (LLM plus fal.ai media),
 * what the owner was charged, where the money went (each model, search,
 * overhead, pictures, short videos, talking videos), and which tools he used.
 */
export async function CmoSpendTable({
  spend,
  days,
  periods,
  withEvals,
}: {
  spend: AdminCmoSpend;
  days: number;
  periods: number[];
  /** Eval-lane Cusos are listed too; by default totals are customers' only. */
  withEvals: boolean;
}) {
  const href = (period: number, evals: boolean) =>
    `/admin/cmo-spend?days=${period}${evals ? "&evals=include" : ""}`;
  const [t, format] = await Promise.all([
    getTranslations("App.Admin.CmoSpend"),
    getFormatter(),
  ]);
  const usd = (value: number) =>
    value > 0 && value < 0.001
      ? `<${format.number(0.001, { style: "currency", currency: "USD", maximumFractionDigits: 3 })}`
      : format.number(value, {
          style: "currency",
          currency: "USD",
          minimumFractionDigits: value > 0 && value < 1 ? 3 : 2,
          maximumFractionDigits: value > 0 && value < 1 ? 3 : 2,
        });
  const credits = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  const integer = (value: number) =>
    format.number(value, { maximumFractionDigits: 0 });
  const active = spend.bots.filter(
    (bot) => bot.turns > 0 || bot.mediaCredits > 0 || bot.chargedCredits > 0,
  );
  const totalLlm = active.reduce((sum, bot) => sum + bot.llmUsd, 0);
  const totalMediaUsd = active.reduce((sum, bot) => sum + bot.mediaUsd, 0);
  const total = totalLlm + totalMediaUsd;
  const totalTokens = active.reduce((sum, bot) => sum + botTokens(bot), 0);
  const charged = active.reduce((sum, bot) => sum + bot.chargedCredits, 0);
  const mediaTotals = MEDIA_CATEGORIES.map((category) => ({
    key: category.key,
    label: t(category.key),
    credits: active.reduce((sum, bot) => sum + category.creditsOf(bot), 0),
    usd: active.reduce((sum, bot) => sum + category.usdOf(bot), 0),
  }));
  const summaryCards = [
    {
      key: "totalUsd",
      label: t("totalUsd"),
      value: usd(total),
      detail: t("summaryTotalBreakdown", {
        llm: usd(totalLlm),
        media: usd(totalMediaUsd),
      }),
    },
    {
      key: "llm",
      label: t("llm"),
      value: usd(totalLlm),
      detail: t("tokensCount", { tokens: integer(totalTokens) }),
    },
    ...mediaTotals.map((item) => ({
      key: item.key,
      label: item.label,
      value: usd(item.usd),
      detail: t("creditsCount", { credits: credits(item.credits) }),
    })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">
          {t("summary", {
            bots: active.length,
            spent: usd(total),
            charged: credits(charged),
          })}
        </p>
        <nav
          className="flex flex-wrap items-center gap-1"
          aria-label={t("period")}
        >
          <Link
            href={href(days, !withEvals)}
            className="text-muted-foreground hover:text-foreground me-2 text-sm underline-offset-4 hover:underline"
          >
            {withEvals ? t("hideEvals") : t("showEvals")}
          </Link>
          {periods.map((period) => (
            <Link
              key={period}
              href={href(period, withEvals)}
              aria-current={period === days ? "page" : undefined}
              className={cn(
                "rounded-md px-2.5 py-1 text-sm",
                period === days
                  ? "bg-muted text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t("days", { days: period })}
            </Link>
          ))}
        </nav>
      </div>

      {active.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : (
        <>
          <section aria-label={t("summaryHeading")} className={HOLDER_CLASS}>
            <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {summaryCards.map((card) => (
                <div
                  key={card.key}
                  className={cn(HOLDER_ITEM_CLASS, "space-y-1 px-4 py-3")}
                >
                  <dt className="text-muted-foreground text-xs">
                    {card.label}
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums tracking-tight">
                    {card.value}
                  </dd>
                  <p className="text-muted-foreground text-xs tabular-nums">
                    {card.detail}
                  </p>
                </div>
              ))}
            </dl>
          </section>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("business")}</TableHead>
                <TableHead className="text-right">{t("turns")}</TableHead>
                <TableHead className="text-right">{t("totalUsd")}</TableHead>
                <TableHead className="text-right">{t("llm")}</TableHead>
                {MEDIA_CATEGORIES.map((category) => (
                  <TableHead key={category.key} className="text-right">
                    {t(category.key)}
                  </TableHead>
                ))}
                <TableHead className="text-right">{t("charged")}</TableHead>
                <TableHead>{t("where")}</TableHead>
                <TableHead>{t("planChecks")}</TableHead>
                <TableHead>{t("tools")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {active.map((bot) => {
                const tokens = botTokens(bot);
                return (
                  <TableRow key={bot.sokoBotId} className="align-top">
                    <TableCell>
                      <Link
                        href={`/admin/soko-bots/${bot.sokoBotId}`}
                        className="font-medium hover:underline"
                      >
                        {bot.businessName}
                      </Link>
                      {bot.evalLane ? (
                        <StatusBadge tone="warning" className="ml-2">
                          {t("evalBadge")}
                        </StatusBadge>
                      ) : null}
                      <p className="text-muted-foreground text-xs">
                        {bot.ownerEmail}
                      </p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {bot.turns}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {usd(bot.totalUsd)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div>{usd(bot.llmUsd)}</div>
                      {tokens > 0 ? (
                        <div className="text-muted-foreground text-xs">
                          {t("tokensCount", { tokens: integer(tokens) })}
                        </div>
                      ) : null}
                    </TableCell>
                    {MEDIA_CATEGORIES.map((category) => {
                      const categoryCredits = category.creditsOf(bot);
                      const categoryUsd = category.usdOf(bot);
                      return (
                        <TableCell
                          key={category.key}
                          className="text-right tabular-nums"
                        >
                          {categoryCredits > 0 ? (
                            <>
                              <div>{usd(categoryUsd)}</div>
                              <div className="text-muted-foreground text-xs">
                                {t("creditsCount", {
                                  credits: credits(categoryCredits),
                                })}
                              </div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">
                              {usd(0)}
                            </span>
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell className="text-right tabular-nums">
                      {credits(bot.chargedCredits)}
                    </TableCell>
                    <TableCell>
                      <ul className="space-y-0.5 text-xs">
                        {bot.bySource.map((line) => (
                          <li key={line.source} className="flex gap-2">
                            <span className="w-16 shrink-0 text-right tabular-nums">
                              {usd(line.costUsd)}
                            </span>
                            <span>
                              {sourceName(line.source, t)}
                              <span className="text-muted-foreground">
                                {" "}
                                · {t("calls", { calls: line.calls })}
                              </span>
                            </span>
                          </li>
                        ))}
                        {bot.overheadUsd >= 0.0005 ? (
                          <li className="text-muted-foreground flex gap-2">
                            <span className="w-16 shrink-0 text-right tabular-nums">
                              {usd(bot.overheadUsd)}
                            </span>
                            <span>{t("overhead")}</span>
                          </li>
                        ) : null}
                        {MEDIA_CATEGORIES.map((category) => {
                          const categoryCredits = category.creditsOf(bot);
                          if (categoryCredits <= 0) return null;
                          return (
                            <li key={category.key} className="flex gap-2">
                              <span className="w-16 shrink-0 text-right tabular-nums">
                                {usd(category.usdOf(bot))}
                              </span>
                              <span>
                                {t("mediaWhereLine", {
                                  label: t(category.key),
                                  credits: credits(categoryCredits),
                                })}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </TableCell>
                    <TableCell className="max-w-xs text-xs whitespace-normal">
                      <PlanChecks
                        checks={bot.planChecks}
                        t={t}
                        when={(at) => format.relativeTime(new Date(at))}
                      />
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-xs text-xs whitespace-normal">
                      {bot.tools
                        .map((tool) => `${tool.capability} ${tool.calls}`)
                        .join(" · ")}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}
