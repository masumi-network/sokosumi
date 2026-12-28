"use client";

import type { CmoOverview, CmoResults } from "@sokosumi/core-client";
import { AGENT_NAME } from "../../lib/agent";
import type { BrandBrain } from "../../lib/brand-sections";
import { postingByHand } from "../../lib/by-hand";
import { connectedNetworks, formatDay } from "../../lib/calendar";
import type { CusoMessage } from "../../lib/chat-messages";
import { nextWeeklyReview } from "../../lib/page-lead";
import { parkedPostsNote } from "../../lib/parked";
import { monthStatus, planningLine } from "../../lib/production";
import { mediaEntryIds, monthEntries, waitingLine } from "../../lib/today";
import { type View } from "../../lib/views";
import { type AdActions } from "../ads";
import { businessDisplayName } from "../business-mark";
import { ChannelIcon } from "../channel-icon";
import type { WatchActions } from "../competitor-watch";
import { LocalDay } from "../local-day";
import { BrandStep } from "../onboarding/brand-step";
import type { ConnectMeasurement } from "../onboarding/plan-tabs";
import { StatusDisc } from "../status";
import { MeasureFunnel } from "../strategy-core";
import { AdsPanel } from "./ads-panel";
import { monthSpendSummary } from "./credits-card";
import { ResultsRoiCard } from "./results-roi-card";
import { SpotCheck } from "./spot-check";
import { MonthBar, NetworkBars } from "./today-month";

interface PageProps {
  overview: CmoOverview;
  compose: (text: string) => void;
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="empty">
      <span className="shape" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

const RESULTS_WORKED_PROMPT =
  "Review what worked best in my results so far, what numbers we are still missing, and what we should do more of or drop next.";

export function ResultsPage({
  overview,
  compose,
  openUpdate,
  loadResults,
  connectMeasurement,
  measureError = null,
  ads,
  onChange,
  openView,
}: PageProps & {
  openView: (view: View) => void;
  openUpdate: (id: string) => void;
  loadResults?: (days?: 30 | 90) => Promise<CmoResults | null>;
  connectMeasurement: ConnectMeasurement;
  measureError?: string | null;
  ads: Pick<
    AdActions,
    | "loadAdCampaigns"
    | "setAdCampaignStatus"
    | "createMetaCampaign"
    | "loadAdReviews"
    | "decideAdChange"
    | "loadMetaPreview"
  >;
  onChange: (overview: CmoOverview) => void;
}) {
  const weekly = overview.updates.filter((update) => update.kind === "weekly");
  const networks = connectedNetworks(overview.channels);
  const connected = networks.length > 0;
  const month = monthEntries(overview);
  // Posts the owner put up himself come in without numbers.
  const waitsLine = postingByHand(overview)
    ? "Posted by you, no numbers until you connect."
    : waitingLine(overview);
  const review = nextWeeklyReview(overview);
  const spend = monthSpendSummary(overview.billing.usage);
  const askWorked = (
    <button
      type="button"
      className="button button-secondary button-small"
      onClick={() => compose(RESULTS_WORKED_PROMPT)}
    >
      Ask {AGENT_NAME} what worked
    </button>
  );
  return (
    <div className="page-body">
      {waitsLine ? (
        <p className="cal-waits">
          <StatusDisc
            status={postingByHand(overview) ? "ok" : "warn"}
            decorative
          />
          <span className="grow">{waitsLine}</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={() => openView("channels")}
          >
            Connect
          </button>
        </p>
      ) : null}
      {month.length > 0 ? (
        <section className="card results-month">
          <div className="comp-head">
            <h3>This month</h3>
            {askWorked}
          </div>
          {planningLine(overview.production) ? (
            <p className="muted">{planningLine(overview.production)}</p>
          ) : (
            <>
              <MonthBar
                entries={month}
                media={mediaEntryIds(overview)}
                month={monthStatus(overview)}
                parkedNote={parkedPostsNote(overview)}
              />
              <h3>By network</h3>
              <NetworkBars entries={month} />
              {spend ? (
                <div className="li results-credits">
                  <span className="grow">
                    <span className="num">{spend.headline}</span>
                    {spend.detail ? (
                      <>
                        <br />
                        <span className="note">{spend.detail}</span>
                      </>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    onClick={() => openView("settings")}
                  >
                    See breakdown
                  </button>
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}
      <section className="card">
        <h3>Your numbers</h3>
        <p className="muted">
          {AGENT_NAME} reads real visits, searches and orders from these. Where
          none of them reaches, he estimates and asks you for the number.
        </p>
        <MeasureFunnel
          sources={overview.measurement}
          onConnect={connectMeasurement}
          measureError={measureError}
        />
      </section>
      <AdsPanel
        overview={overview}
        actions={ads}
        onChange={onChange}
        openView={openView}
      />
      <ResultsRoiCard
        trackingConnected={overview.measurement.some(
          (source) =>
            source.status === "connected" &&
            (source.provider === "google_analytics" ||
              source.provider === "shopify"),
        )}
        projectId={overview.projectId}
        loadResults={loadResults}
        fallback={
          <section className="card">
            <h3>Views and clicks</h3>
            <p className="muted">
              {connected ? (
                review ? (
                  <>
                    No numbers yet: your networks report views and clicks after
                    a post has been out for a while. The first ones arrive with
                    the weekly report on{" "}
                    <LocalDay at={review.at} serverZone={review.zone} time />.
                  </>
                ) : (
                  `Your networks haven't reported views or clicks yet. ${AGENT_NAME} says so in each weekly report instead of guessing.`
                )
              ) : (
                `Views and clicks show here once you connect an account and ${AGENT_NAME}'s posts go out. Until then there is nothing to measure.`
              )}
            </p>
            {month.length === 0 ? askWorked : null}
            <ComingUp
              overview={overview}
              openCalendar={() => openView("calendar")}
            />
          </section>
        }
      />
      <section className="card">
        <h3>Weekly reports</h3>
        {weekly.length === 0 ? (
          <p className="muted">
            {review ? (
              <>
                The first weekly report arrives on{" "}
                <LocalDay at={review.at} serverZone={review.zone} time />.
              </>
            ) : (
              "The first weekly report arrives in the week after you approve the strategy."
            )}
          </p>
        ) : (
          <ul className="list">
            {weekly.map((update) => (
              <li key={update.id} className="li">
                <span className="note num">
                  {new Date(update.at).toLocaleDateString("en-GB", {
                    day: "numeric",
                    month: "short",
                  })}
                </span>
                <span className="grow">{update.headline}</span>
                <button
                  type="button"
                  className="button button-secondary button-small"
                  onClick={() => openUpdate(update.id)}
                >
                  Open in chat
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const WEEK_MS = 7 * 86_400_000;

/**
 * What goes out in the next seven days: before any number exists, the work
 * that will produce the numbers is what there is to see.
 */
function ComingUp({
  overview,
  openCalendar,
  now = new Date(),
}: {
  overview: CmoOverview;
  openCalendar: () => void;
  now?: Date;
}) {
  const from = now.toISOString().slice(0, 10);
  const until = new Date(now.getTime() + WEEK_MS).toISOString().slice(0, 10);
  const connected = connectedNetworks(overview.channels);
  const coming = (
    (overview.approvedStrategy ?? overview.strategy)?.calendar ?? []
  )
    .filter(
      (entry) =>
        entry.status === "scheduled" &&
        !entry.notSent &&
        connected.includes(entry.channel.toLowerCase()) &&
        entry.date >= from &&
        entry.date < until,
    )
    .sort((a, b) =>
      `${a.date}${a.time ?? ""}`.localeCompare(`${b.date}${b.time ?? ""}`),
    );
  if (coming.length === 0) return null;
  return (
    <>
      <span className="label">
        Going out in the next seven days: {coming.length}{" "}
        {coming.length === 1 ? "post" : "posts"}
      </span>
      <ul className="list">
        {coming.slice(0, 5).map((entry) => (
          <li key={entry.id} className="li">
            <ChannelIcon channel={entry.channel} size={16} />
            <span className="grow">{entry.title}</span>
            <span className="note num">
              {formatDay(entry.date, {
                weekday: "short",
                day: "numeric",
                month: "short",
              })}
              {entry.time ? `, ${entry.time}` : ""}
            </span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="button button-secondary button-small"
        onClick={openCalendar}
      >
        {coming.length > 5
          ? `See all ${coming.length} in your calendar`
          : "See your calendar"}
      </button>
    </>
  );
}

/** The line under the Results title: how often, and the real next day. */
export function ResultsLead({ overview }: { overview: CmoOverview }) {
  const review = nextWeeklyReview(overview);
  return (
    <>
      Real numbers from your accounts, checked every week.
      {review ? (
        <>
          {" "}
          Next check: <LocalDay at={review.at} serverZone={review.zone} time />.
        </>
      ) : null}
    </>
  );
}

interface BrandBrainPageProps {
  overview: CmoOverview;
  messages: CusoMessage[];
  onSave: (brain: BrandBrain) => Promise<void>;
  onAsk: (text: string) => Promise<void>;
  competitors: WatchActions;
}

/** The hiring review's Brand Brain, without the approval: edit and tell Cuso what's off. */
export function BrandBrainPage({
  overview,
  messages,
  onSave,
  onAsk,
  competitors,
}: BrandBrainPageProps) {
  if (!overview.brandBrain) {
    return <Empty>{AGENT_NAME} is still learning your business.</Empty>;
  }
  return (
    <div className="page-body">
      <BrandStep
        overview={overview}
        messages={messages}
        onCorrect={onAsk}
        onSave={onSave}
        withLead={false}
        competitors={competitors}
      />
      <SpotCheck
        key={overview.projectId}
        website={overview.websiteUrl}
        brand={businessDisplayName(overview)}
        check={async (input) =>
          (await import("../../app/spot-check-action")).runSpotCheck(
            overview.projectId,
            input,
          )
        }
      />
    </div>
  );
}
