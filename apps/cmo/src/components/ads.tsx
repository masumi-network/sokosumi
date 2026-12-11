"use client";

import type {
  CmoAdCampaigns,
  CmoOverview,
  CreateCmoMetaCampaignForProjectData,
} from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useLoaded } from "../hooks/effects/use-loaded";
import { AGENT_NAME } from "../lib/agent";
import { channelKey } from "../lib/channels";
import { adsReturnErrorFromCode } from "../lib/connect-return";
import type { View } from "../lib/views";
import { ViewLink } from "./app/view-link";

type Entry = NonNullable<CmoOverview["strategy"]>["calendar"][number];
type AdAccounts = CmoAdCampaigns["accounts"];
type AdProvider = "google_ads" | "meta_ads";

export type CreateMetaCampaignInput =
  CreateCmoMetaCampaignForProjectData["body"];
export type MetaCampaignObjective = CreateMetaCampaignInput["objective"];

export const META_OBJECTIVES: readonly {
  value: MetaCampaignObjective;
  label: string;
}[] = [
  { value: "OUTCOME_TRAFFIC", label: "Traffic" },
  { value: "OUTCOME_AWARENESS", label: "Awareness" },
  { value: "OUTCOME_ENGAGEMENT", label: "Engagement" },
  { value: "OUTCOME_LEADS", label: "Leads" },
  { value: "OUTCOME_SALES", label: "Sales" },
];

/** What CMO's server does for ads (Sokosumi's Ads beta). */
export interface AdActions {
  connectAds: (
    provider: AdProvider,
    from: "onboarding" | "app",
  ) => Promise<{ url: string | null; error: string | null }>;
  launchAd: (
    entryId: string,
  ) => Promise<{ overview: CmoOverview | null; error: string | null }>;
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

function defaultMetaDailyBudget(overview: CmoOverview): string {
  const ads = (overview.approvedStrategy ?? overview.strategy)?.ads;
  if (!ads || ads.monthly <= 0) return "10";
  const perDay = Math.floor((ads.monthly / 30) * 100) / 100;
  if (perDay <= 0) return "0.01";
  const halfShare = Math.floor((perDay / 2) * 100) / 100;
  return String(halfShare >= 1 ? halfShare : perDay);
}

/**
 * A Meta ad planned in Calendar: lets an owner create a PAUSED campaign shell
 * in their connected Meta Ads account within the approved plan's daily budget.
 * Targeting and creative are finished in Meta Ads Manager before turning it on.
 */
export function MetaAdControl({
  entry,
  overview,
  actions,
  onChange,
}: {
  entry: Entry;
  overview: CmoOverview;
  actions: Pick<AdActions, "createMetaCampaign">;
  onChange: (overview: CmoOverview) => void;
}) {
  const [objective, setObjective] =
    useState<MetaCampaignObjective>("OUTCOME_TRAFFIC");
  const [dailyBudget, setDailyBudget] = useState(() =>
    defaultMetaDailyBudget(overview),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (channelKey(entry.channel) !== "meta_ads") return null;
  if (!actions.createMetaCampaign) return null;

  const metaConnected = overview.adProviders.includes("meta_ads");
  const planAds = (overview.approvedStrategy ?? overview.strategy)?.ads;
  const currency = planAds?.currency?.toUpperCase() ?? "USD";

  return (
    <div className="ads-panel">
      <p className="label">Meta ad</p>
      {!overview.viewerCanApprove ? (
        <p className="note">An owner or admin creates Meta Ads campaigns.</p>
      ) : !metaConnected ? (
        <p className="note">
          Connect Meta Ads in Channels to create a paused campaign shell.
        </p>
      ) : entry.adCampaign ? (
        <p className="note">
          Paused campaign created in Meta Ads. Finish targeting and creative in
          Meta Ads Manager before turning it on.
        </p>
      ) : (
        <form
          className="ads-form"
          onSubmit={async (event) => {
            event.preventDefault();
            const parsedBudget = Number(dailyBudget);
            if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
              setError("Enter a daily budget above zero.");
              return;
            }
            setPending(true);
            setError(null);
            try {
              const result = await actions.createMetaCampaign?.({
                entryId: entry.id,
                objective,
                dailyBudget: parsedBudget,
              });
              if (!result || result.error || !result.overview) {
                setError(
                  result?.error ?? "Could not create the Meta campaign.",
                );
                return;
              }
              onChange(result.overview);
            } catch {
              setError("That didn't go through. Try again.");
            } finally {
              setPending(false);
            }
          }}
        >
          <div className="ads-form-field">
            <label className="label" htmlFor={`meta-obj-${entry.id}`}>
              Objective
            </label>
            <select
              id={`meta-obj-${entry.id}`}
              value={objective}
              onChange={(event) =>
                setObjective(event.target.value as MetaCampaignObjective)
              }
              disabled={pending}
            >
              {META_OBJECTIVES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          <div className="ads-form-field">
            <label className="label" htmlFor={`meta-budget-${entry.id}`}>
              Daily budget ({currency})
            </label>
            <input
              id={`meta-budget-${entry.id}`}
              type="number"
              step="0.01"
              min="0.01"
              value={dailyBudget}
              onChange={(event) => setDailyBudget(event.target.value)}
              required
              disabled={pending}
            />
          </div>
          <div className="ads-actions ads-form-full">
            <button
              type="submit"
              className="button button-secondary button-small"
              disabled={pending}
            >
              {pending ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : null}
              Create paused campaign in Meta
            </button>
            <span className="note">
              Creates a paused campaign shell. Finish targeting and creative in
              Meta Ads Manager before turning it on; turning it on in Meta can
              spend alongside your other ads.
            </span>
          </div>
        </form>
      )}
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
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
    "loadAdCampaigns" | "setAdCampaignStatus" | "createMetaCampaign"
  >;
  onChange: (overview: CmoOverview) => void;
  openView: (view: View) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [metaOpen, setMetaOpen] = useState(false);
  const [metaName, setMetaName] = useState("");
  const [metaObjective, setMetaObjective] =
    useState<MetaCampaignObjective>("OUTCOME_TRAFFIC");
  const [metaBudget, setMetaBudget] = useState(() =>
    defaultMetaDailyBudget(overview),
  );
  const [metaNotice, setMetaNotice] = useState<string | null>(null);
  const connected = overview.adProviders.length > 0;
  const metaConnected = overview.adProviders.includes("meta_ads");
  const planAds = (overview.approvedStrategy ?? overview.strategy)?.ads;
  const currency = planAds?.currency?.toUpperCase() ?? "USD";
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
      {metaConnected &&
      overview.viewerCanApprove &&
      actions.createMetaCampaign ? (
        <div className="ads-panel">
          {metaOpen ? (
            <form
              className="ads-form"
              onSubmit={async (event) => {
                event.preventDefault();
                const trimmedName = metaName.trim();
                if (!trimmedName) {
                  setError("Enter a campaign name.");
                  return;
                }
                const parsedBudget = Number(metaBudget);
                if (!Number.isFinite(parsedBudget) || parsedBudget <= 0) {
                  setError("Enter a daily budget above zero.");
                  return;
                }
                setPending("meta-create");
                setError(null);
                setMetaNotice(null);
                try {
                  const result = await actions.createMetaCampaign?.({
                    name: trimmedName,
                    objective: metaObjective,
                    dailyBudget: parsedBudget,
                  });
                  if (!result || result.error || !result.overview) {
                    setError(
                      result?.error ?? "Could not create the Meta campaign.",
                    );
                    return;
                  }
                  onChange(result.overview);
                  setAccounts(await loadAdCampaigns("LAST_7_DAYS"));
                  setMetaName("");
                  setMetaOpen(false);
                  setMetaNotice(
                    "Paused campaign created in Meta Ads. Finish targeting and creative in Meta Ads Manager before turning it on.",
                  );
                } catch {
                  setError("That didn't go through. Try again.");
                } finally {
                  setPending(null);
                }
              }}
            >
              <div className="ads-form-field ads-form-full">
                <label className="label" htmlFor="ads-meta-name">
                  Meta campaign name
                </label>
                <input
                  id="ads-meta-name"
                  type="text"
                  value={metaName}
                  onChange={(event) => setMetaName(event.target.value)}
                  required
                  disabled={pending !== null}
                />
              </div>
              <div className="ads-form-field">
                <label className="label" htmlFor="ads-meta-obj">
                  Objective
                </label>
                <select
                  id="ads-meta-obj"
                  value={metaObjective}
                  onChange={(event) =>
                    setMetaObjective(
                      event.target.value as MetaCampaignObjective,
                    )
                  }
                  disabled={pending !== null}
                >
                  {META_OBJECTIVES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ads-form-field">
                <label className="label" htmlFor="ads-meta-budget">
                  Daily budget ({currency})
                </label>
                <input
                  id="ads-meta-budget"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={metaBudget}
                  onChange={(event) => setMetaBudget(event.target.value)}
                  required
                  disabled={pending !== null}
                />
              </div>
              <p className="note ads-form-full">
                Creates a paused campaign shell in Meta Ads. Finish targeting
                and creative in Meta Ads Manager before turning it on; turning
                it on in Meta can spend alongside your other ads.
              </p>
              <div className="ads-actions ads-form-full">
                <button
                  type="submit"
                  className="button button-secondary button-small"
                  disabled={pending !== null}
                >
                  {pending === "meta-create" ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : null}
                  Create paused campaign in Meta
                </button>
                <button
                  type="button"
                  className="button button-ghost button-small"
                  disabled={pending !== null}
                  onClick={() => setMetaOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <div className="ads-actions">
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => {
                  setError(null);
                  setMetaNotice(null);
                  setMetaOpen(true);
                }}
              >
                Create paused campaign in Meta
              </button>
            </div>
          )}
          {metaNotice ? (
            <p className="note" role="status">
              {metaNotice}
            </p>
          ) : null}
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
