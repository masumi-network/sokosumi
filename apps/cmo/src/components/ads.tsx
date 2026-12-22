"use client";

import type {
  CmoAdCampaigns,
  CmoAdReviews,
  CmoMetaPreview,
  CmoOverview,
  CreateCmoMetaCampaignForProjectData,
  DecideCmoAdChangeData,
} from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useEventListener } from "../hooks/effects/use-event-listener";
import { useLoaded } from "../hooks/effects/use-loaded";
import { metaBudgetStep } from "../lib/ads";
import { channelKey } from "../lib/channels";
import { adsReturnErrorFromCode } from "../lib/connect-return";
import type { ManagedGoogleAds } from "../lib/managed-google";
import { SubmitButton } from "./submit-button";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
export type AdAccounts = CmoAdCampaigns["accounts"];
type AdProvider = "google_ads" | "meta_ads";

export type CreateMetaCampaignInput =
  CreateCmoMetaCampaignForProjectData["body"];
/** What CMO's server does for ads (Sokosumi's Ads beta). */
export interface AdActions {
  managedGoogleAds?: ManagedGoogleAds;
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
  /** The monthly budget of the owner's own Meta ad account; zero clears it. */
  setMetaAdBudget?: (
    accountId: string,
    monthly: number,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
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
  // Back can restore the page exactly as it was when we left for consent.
  useEventListener("window", "pageshow", (event) => {
    if (event.persisted) setPending(false);
  });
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
    <div className="paid-panel">
      <p className="label">Search ad</p>
      <p className="note">Keywords: {ad.keywords.join(", ")}</p>
      <p className="note">Headlines: {ad.headlines.join(" · ")}</p>
      <p className="note">Descriptions: {ad.descriptions.join(" · ")}</p>
      <p className="note">Sends people to {ad.finalUrl}</p>
      {!overview.viewerCanApprove ? (
        <p className="note">An owner or admin launches ads.</p>
      ) : !googleConnected ? (
        <p className="note">Set up Google ads in Channels before launching.</p>
      ) : !entry.adCampaign && !overview.approvedStrategy?.ads?.monthly ? (
        <p className="note">Approve a strategy with an ad budget to launch.</p>
      ) : entry.adCampaign ? (
        <div className="ads-actions">
          <span className="note">
            Saved in Google Ads. Check Ads for its current status.
          </span>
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
          {overview.approvedStrategy?.ads?.monthly ? (
            <button
              type="button"
              className="button button-ghost button-small"
              disabled={pending}
              onClick={() => void run(() => actions.launchAd(entry.id))}
            >
              Start again
            </button>
          ) : null}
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
            Uses your marketing balance after review. We reserve up to twice the
            average daily budget per day, through the funded end date or month
            end.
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
      <p className="note">
        {META_ADS_OFFERED
          ? "Connect Meta Ads in Channels to review this ad."
          : "Meta ads are not available yet."}
      </p>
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
  const unit = metaBudgetStep(ad.currency);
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
    <section className="paid-panel">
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
    <section className={pendingOnly ? "card paid-panel" : "paid-panel"}>
      <h3>Weekly Google Search review</h3>
      {reviews.map((r) => (
        <div key={r.id} className="paid-panel">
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
            {r.qualifiedLeads === null
              ? "Qualified lead data is unavailable."
              : r.costPerQualifiedLead === null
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
                className="paid-panel"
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

export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
  }).format(amount);
}
