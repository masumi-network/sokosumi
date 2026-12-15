"use client";

import type {
  CmoOverview,
  CmoResults,
  CmoSubscriptionPlan,
} from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useRef, useState, useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";
import type { BrandBrain } from "../../lib/brand-sections";
import {
  channelLabel,
  connectedNetworks,
  formatDay,
  SOCIAL_PROVIDERS,
} from "../../lib/calendar";
import type { CusoMessage } from "../../lib/chat-messages";
import { cusoSubscribed } from "../../lib/cuso-subscribed";
import { nextWeeklyReview } from "../../lib/page-lead";
import {
  dismissedChannelSet,
  manualChannelSet,
  parkedPostsNote,
} from "../../lib/parked";
import { monthStatus, planningLine } from "../../lib/production";
import { strategyApproved } from "../../lib/strategy";
import { mediaEntryIds, monthEntries, waitingLine } from "../../lib/today";
import { cusoPath, type View } from "../../lib/views";
import { type AdActions, AdsPanel, ConnectAdsButton } from "../ads";
import { hostOf } from "../brand-profile";
import { ChannelIcon } from "../channel-icon";
import { ChannelReview, type SetChannelMode } from "../channel-review";
import type { WatchActions } from "../competitor-watch";
import { LocalDay } from "../local-day";
import { BrandStep } from "../onboarding/brand-step";
import type { ConnectMeasurement } from "../onboarding/plan-tabs";
import { SiteDisclosures } from "../site-disclosures";
import { AdminRestart, StartOver } from "../start-over";
import { StatusDisc, StatusText } from "../status";
import { MeasureFunnel } from "../strategy-core";
import type { StartTopUp } from "../top-up";
import { ConnectAgentCard } from "./connect-agent-card";
import { CreditsCard, monthSpendSummary } from "./credits-card";
import {
  EmailAsksSetting,
  RecoveryEmailsSetting,
  type SaveEmailChoice,
} from "./email-asks";
import { ResultsRoiCard } from "./results-roi-card";
import {
  type ChangePlan,
  type OpenPortal,
  SubscriptionCard,
} from "./subscription-card";
import { type SetTimeZone, TimeZoneSetting } from "./time-zone";
import { MonthBar, NetworkBars } from "./today-month";
import {
  type VideoSettingsActions,
  VideoSettingsCard,
} from "./video-settings-card";
import { ViewLink } from "./view-link";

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
  const waitsLine = waitingLine(overview);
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
          <StatusDisc status="warn" decorative />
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
    </div>
  );
}

type Provider = (typeof SOCIAL_PROVIDERS)[number];

/** Starts a network's connection; the provider sends the founder back to CMO. */
export type ConnectChannel = (
  provider: Provider,
) => Promise<{ url: string | null; error: string | null }>;

/** Disconnects a connected social account and returns the refreshed overview. */
export type DisconnectChannel = (
  socialConnectionId: string,
) => Promise<{ overview: CmoOverview | null; error: string | null }>;

/** Networks where one sign-in reaches several accounts, so the pick can change. */
const PICKED_ACCOUNT: ReadonlySet<Provider> = new Set(["linkedin", "facebook"]);

const AD_PROVIDERS = [
  ["google_ads", "Google Ads"],
  ["meta_ads", "Meta ads"],
] as const;

export function ChannelsPage({
  overview,
  connect,
  connectAds,
  onChange,
  connectError = null,
  adsError = null,
  change,
  disconnect,
  setChannelMode,
  openSeo,
  openNewsletter,
  connectMeasurement,
  measureError = null,
}: PageProps & {
  connect: ConnectChannel;
  onChange: (overview: CmoOverview) => void;
  connectAds: AdActions["connectAds"];
  /** Why the connection that sent the founder back did not finish. */
  connectError?: string | null;
  /** Why the ad-account connection that sent the founder back did not finish. */
  adsError?: string | null;
  /** Signs in again to put another account in a connection's place. */
  change?: (socialConnectionId: string) => ReturnType<ConnectChannel>;
  /** Disconnects a connected social account from this Cuso's Project. */
  disconnect?: DisconnectChannel;
  /** Updates how an unconnected social channel produces posts. */
  setChannelMode?: (
    channel: string,
    mode: "manual" | "dismissed" | "parked",
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  /** Opens the SEO tab, where search work and Search Console live. */
  openSeo: () => void;
  /** Opens the Newsletter tab, where list, sender and issues live. */
  openNewsletter: () => void;
  connectMeasurement: ConnectMeasurement;
  /** Why the measurement connection that sent the founder back did not finish. */
  measureError?: string | null;
}) {
  const [pending, setPending] = useState<Provider | null>(null);
  const [confirming, setConfirming] = useState<Provider | null>(null);
  const [disconnecting, setDisconnecting] = useState<Provider | null>(null);
  const [updatingMode, setUpdatingMode] = useState<Provider | null>(null);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(adsError ?? connectError);
  const [, startTransition] = useTransition();
  const disconnectInFlightRef = useRef(false);
  const disconnectButtonsRef = useRef<
    Partial<Record<Provider, HTMLButtonElement | null>>
  >({});
  const focusAfterDisconnectRef = useRef<Provider | null>(null);
  const dismissed = dismissedChannelSet(overview);
  const manual = manualChannelSet(overview);
  const busy =
    pending !== null || disconnecting !== null || updatingMode !== null;

  async function restoreChannel(provider: Provider) {
    if (!setChannelMode || busy) return;
    setUpdatingMode(provider);
    setError(null);
    setNotice(null);
    try {
      const result = await setChannelMode(provider, "parked");
      if (result.error || !result.overview) {
        setError(result.error ?? "Could not update this channel. Try again.");
        return;
      }
      setNotice(`Showing ${channelLabel(provider)} placeholders again.`);
      onChange(result.overview);
    } catch {
      setError("Could not update this channel. Try again.");
    } finally {
      setUpdatingMode(null);
    }
  }

  function start(provider: Provider, replaceId?: string) {
    setConfirming(null);
    setDisconnectError(null);
    setNotice(null);
    setPending(provider);
    setError(null);
    startTransition(async () => {
      const result =
        replaceId && change ? await change(replaceId) : await connect(provider);
      if (result.url) {
        window.location.assign(result.url);
        return;
      }
      setPending(null);
      setError(
        result.error && /configured|unavailable|set up/i.test(result.error)
          ? "Connecting accounts isn't available here yet."
          : (result.error ?? "Could not start connecting. Try again."),
      );
    });
  }

  function toggleConfirm(provider: Provider) {
    if (busy) return;
    setDisconnectError(null);
    setNotice(null);
    setConfirming((current) => (current === provider ? null : provider));
  }

  function cancelConfirm(provider: Provider) {
    if (disconnecting) return;
    setConfirming(null);
    setDisconnectError(null);
    disconnectButtonsRef.current[provider]?.focus();
  }

  async function confirmDisconnect(provider: Provider, connectionId: string) {
    if (!disconnect || disconnectInFlightRef.current) return;
    disconnectInFlightRef.current = true;
    setDisconnecting(provider);
    setDisconnectError(null);
    setNotice(null);
    try {
      const result = await disconnect(connectionId);
      if (result.error || !result.overview) {
        setDisconnectError(
          result.error ?? "Could not disconnect the account. Try again.",
        );
        return;
      }
      focusAfterDisconnectRef.current = provider;
      setConfirming(null);
      setNotice(`Disconnected ${channelLabel(provider)}.`);
      onChange(result.overview);
    } catch {
      setDisconnectError("Could not disconnect the account. Try again.");
    } finally {
      disconnectInFlightRef.current = false;
      setDisconnecting(null);
    }
  }

  return (
    <div className="page-body">
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
      <section className="card">
        <h3>Social accounts</h3>
        {notice ? (
          <p className="note" role="status">
            {notice}
          </p>
        ) : null}
        <ul className="list">
          {SOCIAL_PROVIDERS.filter(
            // TikTok only where Core can connect it (it holds a Zernio key).
            (provider) => provider !== "tiktok" || overview.tiktokEnabled,
          ).map((provider) => {
            const label = channelLabel(provider);
            const account = overview.channels.find(
              (channel) => channel.provider.toLowerCase() === provider,
            );
            const status = account?.status.toUpperCase();
            const active = status === "ACTIVE";
            const disconnected = !account || status === "DISCONNECTED";
            const needsReconnect = Boolean(account && !active && !disconnected);
            const accountName = account
              ? (account.handle ?? account.displayName)
              : null;
            const isConfirming =
              active &&
              Boolean(account) &&
              Boolean(disconnect) &&
              confirming === provider;
            return (
              <li
                key={provider}
                className="crow"
                onKeyDown={(event) => {
                  if (
                    isConfirming &&
                    event.key === "Escape" &&
                    !disconnecting
                  ) {
                    event.preventDefault();
                    cancelConfirm(provider);
                  }
                }}
              >
                <ChannelIcon channel={provider} size={20} />
                <span className="grow">
                  <b>{label}</b>
                  <br />
                  <span className="note">
                    {disconnected
                      ? dismissed.has(provider)
                        ? "Turned off"
                        : manual.has(provider)
                          ? "Not connected · manual drafts"
                          : "Not connected"
                      : `${accountName ?? "Connected"}${account.personalProfile ? " · your personal profile" : ""}`}
                    {provider === "tiktok"
                      ? ". You confirm each video before it goes out."
                      : null}
                  </span>
                </span>
                {active ? (
                  <span className="crow-actions">
                    <StatusText>Connected</StatusText>
                    {account && change && PICKED_ACCOUNT.has(provider) ? (
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => start(provider, account.id)}
                      >
                        {pending === provider ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        Change
                      </button>
                    ) : null}
                    {account && disconnect ? (
                      <button
                        ref={(node) => {
                          disconnectButtonsRef.current[provider] = node;
                        }}
                        type="button"
                        className="button button-ghost button-small"
                        aria-label={`Disconnect ${label}`}
                        aria-expanded={isConfirming}
                        disabled={busy}
                        onClick={() => toggleConfirm(provider)}
                      >
                        Disconnect
                      </button>
                    ) : null}
                  </span>
                ) : (
                  <span className="crow-actions">
                    {dismissed.has(provider) && setChannelMode ? (
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busy}
                        onClick={() => void restoreChannel(provider)}
                      >
                        {updatingMode === provider
                          ? "Restoring…"
                          : "Show again"}
                      </button>
                    ) : null}
                    <button
                      ref={(node) => {
                        if (
                          node &&
                          focusAfterDisconnectRef.current === provider
                        ) {
                          focusAfterDisconnectRef.current = null;
                          node.focus();
                        }
                      }}
                      type="button"
                      className="button button-secondary button-small"
                      disabled={busy}
                      onClick={() => start(provider)}
                    >
                      {pending === provider ? (
                        <Loader2
                          size={14}
                          className="spin"
                          aria-hidden="true"
                        />
                      ) : null}
                      {needsReconnect ? "Reconnect" : "Connect"}
                    </button>
                  </span>
                )}
                {isConfirming && account ? (
                  <div
                    className="crow-confirm"
                    role="region"
                    aria-label={`Disconnect ${label}`}
                  >
                    <p className="note">
                      Disconnect {label}
                      {accountName ? ` (${accountName})` : ""}? Scheduled posts
                      on {label} will not go out until you connect an account
                      again.
                    </p>
                    {disconnectError ? (
                      <p className="note" role="alert">
                        {disconnectError}
                      </p>
                    ) : null}
                    <div className="crow-confirm-actions">
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        disabled={busy}
                        onClick={() => confirmDisconnect(provider, account.id)}
                      >
                        {disconnecting === provider ? (
                          <Loader2
                            size={14}
                            className="spin"
                            aria-hidden="true"
                          />
                        ) : null}
                        {disconnecting === provider
                          ? "Disconnecting…"
                          : "Yes, disconnect"}
                      </button>
                      <button
                        type="button"
                        className="button button-ghost button-small"
                        disabled={busy}
                        onClick={() => cancelConfirm(provider)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
      <section className="card">
        <h3>Ad accounts</h3>
        <p className="muted">
          Optional. {AGENT_NAME} writes the ads; you launch each one, and they
          never spend more than your strategy's ad budget.
        </p>
        <ul className="list">
          {AD_PROVIDERS.map(([provider, label]) => (
            <li key={provider} className="crow">
              <ChannelIcon channel={provider} size={20} />
              <span className="grow">
                <b>{label}</b>
              </span>
              {overview.adProviders.includes(provider) ? (
                <StatusText>Connected</StatusText>
              ) : (
                <ConnectAdsButton
                  provider={provider}
                  from="app"
                  connectAds={connectAds}
                />
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h3>Newsletter</h3>
        <MailingList
          size={overview.mailingListSize}
          openNewsletter={openNewsletter}
        />
      </section>
      <section className="card">
        <h3>Your numbers</h3>
        <p className="muted">
          Connect these and {AGENT_NAME} reads real searches, visits and orders
          instead of estimating them.
        </p>
        <MeasureFunnel
          sources={overview.measurement}
          onConnect={connectMeasurement}
          measureError={measureError}
          connectedLinks={{
            google_search_console: (
              <ViewLink view="seo" open={openSeo} className="ob-link">
                Open SEO
              </ViewLink>
            ),
          }}
        />
      </section>
      <p className="note">
        {AGENT_NAME} plans for every channel he can reach, and never posts
        outside the strategy you approved.
      </p>
    </div>
  );
}

interface MailingListProps {
  size: number;
  openNewsletter: () => void;
}

/** The addresses Cuso writes the newsletter for; the owner sends each issue from CMO. */
function MailingList({ size, openNewsletter }: MailingListProps) {
  const count = new Intl.NumberFormat("en-GB").format(size);
  return (
    <>
      <p className="muted">
        {AGENT_NAME} writes each issue for the people on your list. Approve and
        send directly from Newsletter.
      </p>
      <div className="li">
        <span className="grow">
          <b>Send from here</b>
          <br />
          <span className="note">
            Set up your sender, manage subscribers, and approve and send issues
            in one place.
          </span>
        </span>
        <ViewLink
          view="newsletter"
          open={openNewsletter}
          className="button button-secondary button-small"
        >
          Open Newsletter
        </ViewLink>
      </div>
      <div className="li">
        <span className="grow">
          {size > 0 ? (
            <StatusText>
              <span className="num">{count}</span> addresses
            </StatusText>
          ) : (
            <span className="muted">No list yet</span>
          )}
        </span>
      </div>
    </>
  );
}

export function SettingsPage({
  setChannelMode,
  overview,
  name,
  email,
  startOver,
  adminRestart,
  mayHire = false,
  setTimeZone,
  setEmailAsks,
  setRecoveryEmails,
  signOut,
  topUp,
  plans,
  changePlan,
  openPortal,
  subscribe,
  openPictures,
  videoSettings,
  onChange,
}: PageProps & {
  name: string;
  email: string;
  startOver: () => Promise<string | null>;
  /** Platform admin in-place restart; rendered only when `overview.canAdminRestart` is true. */
  adminRestart?: () => Promise<string | null>;
  /** The person may hire another Cuso; without it the offer is left out. */
  mayHire?: boolean;
  setTimeZone: SetTimeZone;
  setEmailAsks: SaveEmailChoice;
  setRecoveryEmails: SaveEmailChoice;
  signOut: () => Promise<void>;
  /** The top-up checkout, or null when this Cuso may not top up. */
  topUp: StartTopUp | null;
  /** The CMO plans; read only for a viewer who may change the plan. */
  plans: CmoSubscriptionPlan[];
  changePlan: ChangePlan;
  openPortal: OpenPortal;
  /** Starts the CMO plan checkout. */
  subscribe: StartTopUp;
  /** Opens every picture Cuso made. */
  openPictures?: () => void;
  setChannelMode?: SetChannelMode;
  /** Talking/short video and presenter photo controls. */
  videoSettings?: VideoSettingsActions;
  onChange?: (overview: CmoOverview) => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const connected = connectedNetworks(overview.channels);
  return (
    <div className="page-body">
      <SubscriptionCard
        billing={overview.billing}
        plans={plans}
        changePlan={changePlan}
        openPortal={openPortal}
        subscribe={subscribe}
      />
      <CreditsCard billing={overview.billing} topUp={topUp} />
      {openPictures ? (
        <section className="card">
          <h3>Pictures</h3>
          <div className="li">
            <span className="grow note">
              Every picture {AGENT_NAME} made for your posts: the one on each
              post, and the ones he left out and why.
            </span>
            <a
              className="button button-secondary button-small"
              href={cusoPath("pictures", overview.projectId)}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                openPictures();
              }}
            >
              See pictures
            </a>
          </div>
        </section>
      ) : null}
      {videoSettings ? (
        <VideoSettingsCard
          overview={overview}
          actions={videoSettings}
          onChange={onChange}
        />
      ) : null}
      <section className="card">
        <h3>Posting permissions</h3>
        <p className="muted">
          Choose which strategy posts need your approval. Review includes
          scheduled posts. Switching back to auto-publish leaves waiting drafts
          for you to approve.
        </p>
        <ul className="list">
          {SOCIAL_PROVIDERS.filter(
            (provider) =>
              provider !== "tiktok" ||
              connected.includes(provider) ||
              overview.tiktokEnabled,
          ).map((provider) => {
            const active = connected.includes(provider);
            return (
              <li key={provider} className="li setting-row">
                <ChannelIcon channel={provider} size={18} />
                <span className="grow">
                  <b>{channelLabel(provider)}</b>
                  {!active ? (
                    <span className="note muted"> · Not connected</span>
                  ) : null}
                </span>
                <ChannelReview
                  provider={provider}
                  overview={overview}
                  busy={saving !== null}
                  save={
                    setChannelMode && onChange
                      ? async (mode) => {
                          setSaving(provider);
                          setReviewNotice(null);
                          try {
                            const result = await setChannelMode(provider, mode);
                            if (result.overview) {
                              onChange(result.overview);
                              setReviewNotice(
                                `Saved for ${channelLabel(provider)}.`,
                              );
                            } else
                              setReviewNotice(
                                result.error ??
                                  "Could not save your choice. Try again.",
                              );
                          } catch {
                            setReviewNotice(
                              "Could not save your choice. Try again.",
                            );
                          } finally {
                            setSaving(null);
                          }
                        }
                      : undefined
                  }
                />
              </li>
            );
          })}
        </ul>
        <p className="note" role="status">
          {saving ? "Saving…" : reviewNotice}
        </p>
      </section>
      <section className="card">
        <h3>What {AGENT_NAME} does when</h3>
        <p className="muted">
          Everything here works from your strategy and starts once you approve
          it. The nightly learning runs from day one.
        </p>
        <TimeZoneSetting
          timeZone={overview.timeZone}
          setTimeZone={setTimeZone}
        />
        <ul className="list">
          {overview.routines
            // The reminder is for a strategy waiting; once approved it never runs.
            .filter(
              (routine) =>
                !(
                  routine.key === "cmo-strategy-nudge" &&
                  strategyApproved(overview)
                ),
            )
            .map((routine) => (
              <li key={routine.key} className="li routine">
                <span className="grow">
                  <b>{routine.name}</b>
                  <br />
                  <span className="note">{routine.description}</span>
                </span>
                <span className="note num">
                  {routine.when}
                  {routine.nextRunAt ? (
                    <>
                      <br />
                      Next:{" "}
                      {formatRoutineRun(routine.nextRunAt, routine.timezone)}
                    </>
                  ) : null}
                </span>
              </li>
            ))}
        </ul>
      </section>
      {overview.emailAsks.available ? (
        <section className="card">
          <h3>Email</h3>
          <EmailAsksSetting
            enabled={overview.emailAsks.enabled}
            email={email}
            setEmailAsks={setEmailAsks}
          />
          <RecoveryEmailsSetting
            enabled={overview.emailAsks.recoveryEmails}
            email={email}
            setRecoveryEmails={setRecoveryEmails}
          />
        </section>
      ) : null}
      <ConnectAgentCard businessName={overview.businessName} />
      {mayHire ? (
        <section className="card">
          <h3>Another website</h3>
          <p className="muted">
            Hire another {AGENT_NAME} for a different website. This one keeps
            working.
          </p>
          <a className="button button-secondary button-small" href="/?hire=1">
            Hire {AGENT_NAME} for another website
          </a>
        </section>
      ) : null}
      <section className="card">
        <h3>Account</h3>
        <div className="li">
          <span className="grow">
            {name}
            <br />
            <span className="note">{email}</span>
          </span>
          <form action={signOut}>
            <button
              type="submit"
              className="button button-secondary button-small"
            >
              Sign out
            </button>
          </form>
        </div>
      </section>
      <SiteDisclosures />
      {overview.canAdminRestart && adminRestart ? (
        <section className="card">
          <h3>Restart from scratch (Admin)</h3>
          <p className="muted">
            Clears Brand Brain, strategy, and unsent posts, then restarts
            onboarding from scratch. Keeps the subscription, credits, connected
            accounts, and published posts.
          </p>
          <AdminRestart
            className="button button-secondary button-small"
            adminRestart={adminRestart}
          />
        </section>
      ) : null}
      <section className="card">
        <h3>Stop this {AGENT_NAME}</h3>
        <p className="muted">
          Starting over ends {AGENT_NAME}'s work for{" "}
          {hostOf(overview.websiteUrl)} for good: he stops and his unsent posts
          are canceled. You then hire him again from the start.
        </p>
        <StartOver
          className="button button-secondary button-small"
          startOver={startOver}
          subscribed={cusoSubscribed(overview)}
        />
      </section>
    </div>
  );
}

function formatRoutineRun(at: Date | string, timeZone: string | null): string {
  return new Date(at).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  });
}
