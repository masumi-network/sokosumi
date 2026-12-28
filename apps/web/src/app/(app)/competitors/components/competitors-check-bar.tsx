"use client";

import type { ProjectCompetitors } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useState, useTransition } from "react";
import { PageHeader } from "@/components/page-header";
import { RoutePoller } from "@/components/route-poller";
import { Button } from "@/components/ui/button";
import { useTimeout } from "@/hooks/effects/use-timeout";
import {
  runCompetitorCheck,
  setCompetitorChecks,
} from "@/lib/actions/competitors/action";

type Check = ProjectCompetitors["check"];
type Pending = "switch" | "run" | null;

const SOURCES = ["pages", "news", "ads", "social"] as const;
/** How often the page asks whether the first check has finished. */
const FIRST_CHECK_POLL_MS = 4_000;
/** Three minutes: a check that was not paid for never finishes. */
const FIRST_CHECK_POLLS = 45;

/**
 * The page's header, with the check's buttons, and the weekly check in one
 * line: how it stands, what it costs, and the switch. Off, turning it on is the page's main action. A CMO Project's
 * check is run by CMO, so here it only says how it stands.
 *
 * Core keeps no trace of a first check that never ran (no credits, or an
 * unpaid Cuso), so the page says the first check is running only right
 * after the member turned it on here, and only while it still asks for the
 * result; after that, or on a later visit, it says none has run.
 */
export function CompetitorsCheckBar({
  check,
  competitorCount,
  projectId,
  readOnly,
  search,
  children,
}: {
  check: Check;
  competitorCount: number;
  projectId: string;
  readOnly: boolean;
  /** The header's search, when the page lists findings. */
  search?: ReactNode;
  /** What stands between the header and the check. */
  children?: ReactNode;
}) {
  const tPage = useTranslations("App.Competitors");
  const t = useTranslations("App.Competitors.check");
  const format = useFormatter();
  const [pending, setPending] = useState<Pending>(null);
  const [, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [turnedOn, setTurnedOn] = useState(false);

  const waiting = check.on && !check.lastCheckedAt && competitorCount > 0;
  const running = waiting && turnedOn;
  // The poller gives up after its last ask; so does "running".
  useTimeout(
    () => setTurnedOn(false),
    running ? FIRST_CHECK_POLL_MS * FIRST_CHECK_POLLS : null,
  );
  const day = (date: Date) =>
    format.dateTime(date, { day: "numeric", month: "short" });
  const weekly = check.creditsPerCompetitor * competitorCount;
  const failed = SOURCES.filter(
    (source) => check.sources[source].status === "failed",
  );

  function act(
    kind: Exclude<Pending, null>,
    run: () => Promise<string | null>,
  ) {
    setPending(kind);
    setMessage(null);
    startTransition(async () => {
      setMessage(await run());
      setPending(null);
    });
  }

  const turn = (on: boolean) =>
    act("switch", async () => {
      const result = await setCompetitorChecks({ projectId, on });
      if (!result.ok) return result.error.message ?? t("failed");
      setTurnedOn(on);
      return null;
    });

  const runNow = () =>
    act("run", async () => {
      const result = await runCompetitorCheck({ projectId });
      if (!result.ok) return result.error.message ?? t("failed");
      return result.value === "checked"
        ? null
        : t(`outcome.${result.value}`, { credits: weekly });
    });

  const status = !check.on
    ? "off"
    : running
      ? "running"
      : waiting
        ? "waiting"
        : "on";

  return (
    <>
      <PageHeader
        title={tPage("title")}
        search={search}
        actions={
          readOnly ? null : (
            <>
              {" "}
              {status === "running" || status === "waiting" ? (
                <Button
                  disabled={pending !== null}
                  loading={pending === "run"}
                  onClick={runNow}
                >
                  {t("runNow")}
                </Button>
              ) : null}
              {check.on ? (
                <Button
                  disabled={pending !== null}
                  loading={pending === "switch"}
                  onClick={() => turn(false)}
                >
                  {t("turnOff")}
                </Button>
              ) : (
                <Button
                  disabled={pending !== null}
                  loading={pending === "switch"}
                  onClick={() => turn(true)}
                  variant="primary"
                >
                  {t("turnOn")}
                </Button>
              )}
            </>
          )
        }
      />
      {children}
      <section
        aria-labelledby="competitors-check"
        className="flex min-w-0 flex-col gap-0.5 pb-4"
      >
        <h2 className="text-sm font-medium" id="competitors-check">
          {t(`status.${status}`)}
        </h2>
        <p className="text-muted-foreground text-sm">
          {status === "on" && check.lastCheckedAt
            ? `${t("last", {
                last: day(check.lastCheckedAt),
                next: check.nextCheckAt ? day(check.nextCheckAt) : "",
              })} `
            : null}
          {status === "running" ? `${t("running")} ` : null}
          {status === "waiting"
            ? `${readOnly ? t("waitingCmo") : t("waiting")} `
            : null}
          {t("price", {
            count: competitorCount,
            credits: weekly,
            each: check.creditsPerCompetitor,
          })}
        </p>
        {failed.length > 0 ? (
          <p className="text-muted-foreground text-sm">
            {t("sourceFailed", {
              sources: failed.map((source) => t(`source.${source}`)).join(", "),
              on: String(check.on),
            })}
          </p>
        ) : null}
        {message ? (
          <p className="text-sm" role="alert">
            {message}
          </p>
        ) : null}
        {/* Core runs the first check after it answers "on", outside any action:
          nothing tells the page when it is done, so it asks until it is. */}
        {running ? (
          <RoutePoller
            everyMs={FIRST_CHECK_POLL_MS}
            times={FIRST_CHECK_POLLS}
          />
        ) : null}
      </section>
    </>
  );
}
