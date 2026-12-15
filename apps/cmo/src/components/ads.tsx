"use client";

import type {
  CmoAdCampaigns,
  CmoAdReviews,
  CmoMetaPreview,
  CmoOverview,
  CreateCmoMetaCampaignForProjectData,
  DecideCmoAdChangeData,
} from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLoaded } from "../hooks/effects/use-loaded";
import { AGENT_NAME } from "../lib/agent";
import { channelKey } from "../lib/channels";
import { adsReturnErrorFromCode } from "../lib/connect-return";
import type { View } from "../lib/views";
import { ViewLink } from "./app/view-link";
import { SubmitButton } from "./submit-button";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
type AdAccounts = CmoAdCampaigns["accounts"];
type AdProvider = "google_ads" | "meta_ads";

export type CreateMetaCampaignInput =
  CreateCmoMetaCampaignForProjectData["body"];
/** What CMO's server does for ads (Sokosumi's Ads beta). */
export interface AdActions {
  connectAds: (
    provider: AdProvider,
    from: "onboarding" | "app",
  ) => Promise<{ url: string | null; error: string | null }>;
  launchAd: (
    entryId: string,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  loadAdReviews?: () => Promise<CmoAdReviews["reviews"] | null>;
  decideAdChange?: (body: DecideCmoAdChangeData["body"]) => Promise<{
    reviews: CmoAdReviews["reviews"] | null;
    error: string | null;
  }>;
  loadMetaPreview?: (
    entryId: string,
  ) => Promise<{ data: CmoMetaPreview | null; error: string | null }>;
  createMetaCampaign?: (
    input: CreateMetaCampaignInput,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  setAdCampaignStatus: (input: {
    accountId: string;
    campaignId: string;
    status: "ACTIVE" | "PAUSED";
  }) => Promise<{ overview: CmoOverview | null; error: string | null }>;
  loadAdCampaigns: (
    range: "LAST_7_DAYS" | "LAST_30_DAYS",
  ) => Promise<AdAccounts>;
}

/** Why an ad connection came back without an account, from the return address. */
export function adsReturnError(): string | null {
  if (typeof window === "undefined") return null;
  return adsReturnErrorFromCode(
    new URLSearchParams(window.location.search).get("ads"),
  );
}

/** Starts connecting Google Ads or Meta Ads; the browser goes to their sign-in. */
export function ConnectAdsButton({
  provider,
  from,
  connectAds,
}: {
  provider: AdProvider;
  from: "onboarding" | "app";
  connectAds: AdActions["connectAds"];
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="ads-actions">
      <button
        type="button"
        className="button button-secondary button-small"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          const result = await connectAds(provider, from).catch(() => ({
            url: null,
            error: "Could not start connecting. Try again.",
          }));
          if (result.url) {
            window.location.assign(result.url);
            return;
          }
          setPending(false);
          setError(
            result.error && /configured|not set up/i.test(result.error)
              ? "Connecting ad accounts isn't available here yet."
              : result.error,
          );
        }}
      >
        {pending ? (
          <Loader2 size={14} className="spin" aria-hidden="true" />
        ) : null}
        Connect
      </button>
      {error ? (
        <span className="note" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * A search ad Cuso wrote, in the piece sheet: its keywords and headlines, and
 * Launch for an owner once a Google Ads account is connected. Launching spends
 * money, within the plan's ad budget.
 */
export function SearchAdControl({
  entry,
  overview,
  actions,
  onChange,
}: {
  entry: Entry;
  overview: CmoOverview;
  actions: Pick<AdActions, "launchAd" | "setAdCampaignStatus">;
  onChange: (overview: CmoOverview) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ad = entry.searchAd;
  if (!ad) return null;
  const googleConnected = overview.adProviders.includes("google_ads");

  async function run(
    change: () => Promise<{
      overview: CmoOverview | null;
      error: string | null;
    }>,
  ) {
    setPending(true);
    setError(null);
    const result = await change().catch(() => ({
      overview: null,
      error: "That didn't go through. Try again.",
    }));
    setPending(false);
    if (result.overview) onChange(result.overview);
    setError(result.error);
  }

  return (
    <div className="ads-panel">
      <p className="label">Search ad</p>
      <p className="note">Keywords: {ad.keywords.join(", ")}</p>
      <p className="note">Headlines: {ad.headlines.join(" · ")}</p>
      <p className="note">Sends people to {ad.finalUrl}</p>
      {!overview.viewerCanApprove ? (
        <p className="note">An owner or admin launches ads.</p>
      ) : !googleConnected ? (
        <p className="note">Connect Google Ads in Channels to launch it.</p>
      ) : entry.adCampaign ? (
        <div className="ads-actions">
          <span className="note">Launched in Google Ads.</span>
          <button
            type="button"
            className="button button-ghost button-small"
            disabled={pending}
            onClick={() => {
              const launched = entry.adCampaign;
              if (!launched) return;
              void run(() =>
                actions.setAdCampaignStatus({ ...launched, status: "PAUSED" }),
              );
            }}
          >
            Pause
          </button>
          <button
            type="button"
            className="button button-ghost button-small"
            disabled={pending}
            onClick={() => void run(() => actions.launchAd(entry.id))}
          >
            Start again
          </button>
        </div>
      ) : (
        <div className="ads-actions">
          <button
            type="button"
            className="button button-secondary button-small"
            disabled={pending}
            onClick={() => void run(() => actions.launchAd(entry.id))}
          >
            {pending ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : null}
            Launch ad
          </button>
          <span className="note">
            Starts spending from your strategy's ad budget.
          </span>
        </div>
      )}
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function defaultMetaDailyBudget(maxDaily: number, unit: number): number {
  const scale = 1 / unit;
  const half = Math.floor((maxDaily * scale) / 2) / scale;
  return half >= 1 ? half : maxDaily;
}

/**
 * A Meta ad planned in Calendar lets an owner review the audience, Page and
 * creative before creating a PAUSED campaign, ad set and ad in their connected
 * Meta Ads account within the approved plan's daily budget. Launching the
 * reviewed package requires a separate owner action.
 */
export function MetaAdControl({
  entry,
  overview,
  actions,
  onChange,
}: {
  entry: Entry;
  overview: CmoOverview;
  actions: Pick<
    AdActions,
    "createMetaCampaign" | "loadMetaPreview" | "setAdCampaignStatus"
  >;
  onChange: (overview: CmoOverview) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = overview.adProviders.includes("meta_ads");
  const isMeta = channelKey(entry.channel) === "meta_ads";
  const { loadMetaPreview, createMetaCampaign } = actions;
  const load = useMemo(
    () =>
      isMeta && connected && overview.viewerCanApprove && loadMetaPreview
        ? () => loadMetaPreview(entry.id)
        : null,
    [isMeta, connected, overview.viewerCanApprove, loadMetaPreview, entry.id],
  );
  const { value, loading, failed, reload } = useLoaded(load, {
    resetKey: entry.adCampaign?.campaignId,
    resetOnChange: true,
  });
  if (!isMeta) return null;
  if (!overview.viewerCanApprove)
    return <p className="note">An owner or admin manages Meta ads.</p>;
  if (!connected)
    return (
      <p className="note">Connect Meta Ads in Channels to review this ad.</p>
    );
  const data = value?.data;
  if (!data)
    return (
      <div className="ads-actions">
        <p className="note">
          {loading
            ? "Checking the audience and ad…"
            : (value?.error ?? "Could not load this ad.")}
        </p>
        {failed || value?.error ? (
          <button
            className="button button-small"
            type="button"
            onClick={reload}
          >
            Retry
          </button>
        ) : null}
        {entry.adCampaign ? (
          <a
            href="https://adsmanager.facebook.com/adsmanager/manage/campaigns"
            target="_blank"
            rel="noreferrer"
          >
            Open Ads Manager
          </a>
        ) : null}
      </div>
    );
  const { preview: ad, campaign } = data;
  const active = campaign?.status === "ACTIVE";
  const unit =
    10 **
    -(
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: ad.currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  const destination = new URL(ad.url);
  const country = new Intl.DisplayNames(["en"], { type: "region" }).of(
    ad.country,
  );
  const language = new Intl.DisplayNames(["en"], { type: "language" }).of(
    ad.language,
  );
  async function run(
    action: () => ReturnType<AdActions["setAdCampaignStatus"]>,
  ) {
    setPending(true);
    setError(null);
    try {
      const result = await action();
      if (result.overview) {
        onChange(result.overview);
        reload();
      } else setError(result.error ?? "Could not update this ad.");
    } catch {
      setError("Could not reach Meta. Check Ads Manager before trying again.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="ads-panel">
      <h4>
        Meta ad{" "}
        {campaign
          ? active
            ? "· Running"
            : campaign.status === "PAUSED"
              ? "· Paused"
              : "· Check status in Meta"
          : ""}
      </h4>
      <p className="note">
        {country} · {language} · Ages 18 to 65+ · Broad audience
      </p>
      <p className="note">
        Meta aims for website clicks and charges each time it shows the ad.
      </p>
      {ad.media.kind === "image" ? (
        <img className="ads-preview" src={ad.media.url} alt={ad.headline} />
      ) : (
        <video
          className="ads-preview"
          src={ad.media.url}
          controls
          muted
          playsInline
        />
      )}
      <p>{ad.primary}</p>
      <strong>{ad.headline}</strong>
      {ad.description ? <p>{ad.description}</p> : null}
      <a className="note" href={ad.url} target="_blank" rel="noreferrer">
        {ad.button.replaceAll("_", " ").toLowerCase()} · {destination.host}
        {destination.pathname}
      </a>
      {campaign ? (
        <>
          <p className="note">
            {ad.pages.find((page) => page.id === campaign.pageId)?.name} ·{" "}
            {money(campaign.dailyBudget, ad.currency)} a day
          </p>
          <div className="ads-actions">
            {active || campaign.status === "PAUSED" ? (
              <button
                type="button"
                className="button button-secondary button-small"
                disabled={pending || loading}
                onClick={() =>
                  void run(() =>
                    actions.setAdCampaignStatus({
                      accountId: campaign.accountId,
                      campaignId: campaign.campaignId,
                      status: active ? "PAUSED" : "ACTIVE",
                    }),
                  )
                }
              >
                {active ? "Pause" : "Launch / Resume"}
              </button>
            ) : null}
            <a
              className="note"
              href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${ad.account.replace(/^act_/, "")}&selected_campaign_ids=${campaign.campaignId}`}
              target="_blank"
              rel="noreferrer"
            >
              Open in Meta Ads Manager
            </a>
          </div>
          {campaign.status === "PAUSED" ? (
            <p className="note">Launching starts paid delivery.</p>
          ) : null}
        </>
      ) : createMetaCampaign ? (
        <form
          key={ad.revision}
          className="ads-form"
          action={async (form) => {
            const dailyBudget = Number(form.get("budget"));
            const pageId = String(form.get("page"));
            await run(() =>
              createMetaCampaign({
                entryId: entry.id,
                pageId,
                revision: ad.revision,
                dailyBudget,
              }),
            );
          }}
        >
          <label className="ads-form-field">
            Facebook Page
            <select
              name="page"
              required
              defaultValue={ad.pages.length === 1 ? ad.pages[0].id : ""}
            >
              {ad.pages.length > 1 ? (
                <option value="">Choose a Page</option>
              ) : null}
              {ad.pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name}
                </option>
              ))}
            </select>
          </label>
          <label className="ads-form-field">
            Daily budget ({ad.currency})
            <input
              name="budget"
              type="number"
              required
              min={unit}
              step={unit}
              max={ad.maxDaily}
              defaultValue={defaultMetaDailyBudget(ad.maxDaily, unit)}
            />
          </label>
          <p className="note ads-form-full">
            Your strategy allows {money(ad.maxDaily, ad.currency)} a day across
            all ads. Nothing spends until you launch.
          </p>
          <div className="ads-actions ads-form-full">
            <SubmitButton className="button button-secondary button-small">
              Create paused Meta ad
            </SubmitButton>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function WeeklySearch({
  overview,
  actions,
  pendingOnly = false,
}: {
  overview: CmoOverview;
  actions: Pick<AdActions, "loadAdReviews" | "decideAdChange">;
  pendingOnly?: boolean;
}) {
  const { loadAdReviews, decideAdChange } = actions;
  const { value, setValue, failed, reload } = useLoaded(
    overview.adProviders.includes("google_ads") ? loadAdReviews : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canDecide = overview.viewerCanApprove && decideAdChange;
  if (failed && !pendingOnly)
    return (
      <button type="button" className="button button-small" onClick={reload}>
        Retry weekly Search review
      </button>
    );
  const reviews = value?.filter(
    (r) =>
      !pendingOnly || (canDecide && r.proposals.length > r.decisions.length),
  );
  if (!reviews?.length) return null;
  async function decide(body: DecideCmoAdChangeData["body"]) {
    if (!decideAdChange) return;
    setBusy(true);
    setError(null);
    try {
      const result = await decideAdChange(body);
      if (result.reviews) setValue(result.reviews);
      else setError(result.error);
    } catch {
      setError("Could not confirm this change. Refresh to check.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={pendingOnly ? "card ads-panel" : "ads-panel"}>
      <h3>Weekly Google Search review</h3>
      {reviews.map((r) => (
        <div key={r.id} className="ads-panel">
          <strong>{r.name}</strong>
          <p className="note">
            Week reviewed {r.reviewedAt.slice(0, 10)} ·{" "}
            {money(r.spend, r.currency)} spent · {r.clicks} clicks ·{" "}
            {r.conversions} {r.conversions === 1 ? "conversion" : "conversions"}
            {r.costPerConversion !== null
              ? ` · ${money(r.costPerConversion, r.currency)} per conversion`
              : ""}
          </p>
          <p className="note">
            {r.costPerQualifiedLead === null
              ? "Google reported no qualified leads."
              : `${r.qualifiedLeads} qualified ${r.qualifiedLeads === 1 ? "lead" : "leads"} · ${money(r.costPerQualifiedLead, r.currency)} each`}
          </p>
          {r.proposals.length === 0 ? (
            <p className="note">No changes suggested this week.</p>
          ) : null}
          {r.proposals.map((p, index) => {
            const decision = r.decisions.find((d) => d.index === index);
            if (pendingOnly && decision) return null;
            const label =
              p.action === "exclude"
                ? `Exclude the exact search “${p.text}”`
                : p.action === "pause"
                  ? `Pause the keyword “${p.text}”`
                  : `Lower the limit per click from ${money((p.fromMicros ?? 0) / 1e6, r.currency)} to ${money((p.toMicros ?? 0) / 1e6, r.currency)}`;
            return (
              <div
                className="ads-panel"
                key={`${p.action}-${p.criterion ?? p.text}`}
              >
                <p>{label}</p>
                <p className="note">
                  {money(p.spend, r.currency)} spent · {p.clicks} clicks · No
                  conversions
                </p>
                {decision ? (
                  <span className="note">
                    {decision.decision === "apply" ? "Applied" : "Dismissed"}
                  </span>
                ) : canDecide ? (
                  <div className="ads-actions">
                    {(["apply", "dismiss"] as const).map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        disabled={busy}
                        className={
                          choice === "apply"
                            ? "button button-small"
                            : "button button-ghost button-small"
                        }
                        aria-label={`${choice === "apply" ? "Apply" : "Dismiss"} ${label}`}
                        onClick={() =>
                          void decide({
                            reviewId: r.id,
                            index,
                            decision: choice,
                          })
                        }
                      >
                        {choice === "apply" ? "Apply" : "Dismiss"}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
      {error ? (
        <p role="alert" className="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
  }).format(amount);
}

/** The ad accounts' campaigns with last week's numbers, for Results. */
export function AdsPanel({
  overview,
  actions,
  onChange,
  openView,
}: {
  overview: CmoOverview;
  actions: Pick<
    AdActions,
    | "loadAdCampaigns"
    | "setAdCampaignStatus"
    | "createMetaCampaign"
    | "loadAdReviews"
    | "decideAdChange"
    | "loadMetaPreview"
  >;
  onChange: (overview: CmoOverview) => void;
  openView: (view: View) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = overview.adProviders.length > 0;
  const metaConnected = overview.adProviders.includes("meta_ads");
  const metaEntries =
    (overview.approvedStrategy ?? overview.strategy)?.calendar.filter(
      (entry) =>
        channelKey(entry.channel) === "meta_ads" && entry.status !== "skipped",
    ) ?? [];
  const [selected, setSelected] = useState("");
  const selectedEntry = metaEntries.find((entry) => entry.id === selected);
  const { loadAdCampaigns } = actions;
  const loadCampaigns = useMemo(
    () =>
      connected ? () => loadAdCampaigns("LAST_7_DAYS").catch(() => []) : null,
    [connected, loadAdCampaigns],
  );
  const { value: accounts, setValue: setAccounts } = useLoaded(loadCampaigns);

  return (
    <section className="card">
      <h3>Ads</h3>
      <WeeklySearch overview={overview} actions={actions} />
      {!connected ? (
        <p className="muted">
          Connect Google Ads or Meta Ads in{" "}
          <ViewLink view="channels" open={openView}>
            Channels
          </ViewLink>{" "}
          and their numbers show here.
        </p>
      ) : accounts === null ? (
        <p className="muted">Reading your ad accounts…</p>
      ) : accounts.every((account) => account.failed) ? null : accounts.every(
          (account) => account.campaigns.length === 0,
        ) ? (
        <p className="muted">
          No campaigns yet. Launch one of {AGENT_NAME}'s search ads from
          Strategy.
        </p>
      ) : (
        <ul className="list">
          {accounts.flatMap(({ account, campaigns }) =>
            campaigns.map((campaign) => (
              <li key={`${account.id}-${campaign.id}`} className="li">
                <span className="grow">
                  <b>{campaign.name}</b>
                  <br />
                  <span className="note num">
                    {money(campaign.spend, account.currency)} spent ·{" "}
                    {campaign.clicks} clicks
                    {campaign.conversions === null
                      ? ""
                      : ` · ${campaign.conversions} sign-ups or sales`}{" "}
                    · last 7 days
                  </span>
                </span>
                <span className="state">
                  {campaign.status === "ACTIVE" ? "Running" : "Paused"}
                </span>
                {campaign.status === "ACTIVE" ||
                (campaign.status === "PAUSED" &&
                  account.provider !== "meta_ads") ? (
                  <button
                    type="button"
                    className="button button-secondary button-small"
                    disabled={pending !== null || !overview.viewerCanApprove}
                    onClick={async () => {
                      setPending(campaign.id);
                      setError(null);
                      const result = await actions
                        .setAdCampaignStatus({
                          accountId: account.id,
                          campaignId: campaign.id,
                          status:
                            campaign.status === "ACTIVE" ? "PAUSED" : "ACTIVE",
                        })
                        .catch(() => ({
                          overview: null,
                          error: "That didn't go through. Try again.",
                        }));
                      setPending(null);
                      setError(result.error);
                      if (result.overview) {
                        onChange(result.overview);
                        setAccounts(await loadAdCampaigns("LAST_7_DAYS"));
                      }
                    }}
                  >
                    {campaign.status === "ACTIVE" ? "Pause" : "Start"}
                  </button>
                ) : null}
              </li>
            )),
          )}
        </ul>
      )}
      {accounts?.some((account) => account.failed) ? (
        <p className="note">
          An ad account didn't answer. Its campaigns show again once it does.
        </p>
      ) : null}
      {metaConnected && overview.viewerCanApprove ? (
        <div className="ads-panel">
          {metaEntries.length ? (
            <>
              <label className="ads-form-field ads-form">
                Review a Meta ad
                <select
                  value={selected}
                  onChange={(event) => setSelected(event.target.value)}
                >
                  <option value="">Choose a Calendar ad</option>
                  {metaEntries.map((entry) => (
                    <option value={entry.id} key={entry.id}>
                      {entry.title}
                    </option>
                  ))}
                </select>
              </label>
              {selectedEntry ? (
                <MetaAdControl
                  key={selectedEntry.id}
                  entry={selectedEntry}
                  overview={overview}
                  actions={actions}
                  onChange={(next) => {
                    onChange(next);
                    void loadAdCampaigns("LAST_7_DAYS")
                      .then(setAccounts)
                      .catch(() =>
                        setError("Refresh to see the latest campaigns."),
                      );
                  }}
                />
              ) : null}
            </>
          ) : (
            <p className="note">
              Ask {AGENT_NAME} for a Meta ad in Calendar to review it here.
            </p>
          )}
        </div>
      ) : null}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
