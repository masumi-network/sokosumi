"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { useMemo, useState } from "react";
import { useLoaded } from "../../hooks/effects/use-loaded";
import { campaignStatus, generatedAds, managedBudget } from "../../lib/ads";
import { AGENT_NAME } from "../../lib/agent";
import { channelKey } from "../../lib/channels";
import type { View } from "../../lib/views";
import {
  type AdAccounts,
  type AdActions,
  MetaAdControl,
  money,
  WeeklySearch,
} from "../ads";
import { AdEntries } from "./ad-entries";
import { ViewLink } from "./view-link";

/** The ad accounts with last week's numbers, read once the project has one. */
export function useAdAccounts(
  connected: boolean,
  loadAdCampaigns: AdActions["loadAdCampaigns"],
) {
  const load = useMemo(
    () => (connected ? () => loadAdCampaigns("LAST_7_DAYS") : null),
    [connected, loadAdCampaigns],
  );
  return useLoaded<AdAccounts>(load, { resetOnChange: true });
}

/** The ad accounts' campaigns with last week's numbers, shared by Ads and Results. */
export function AdsPanel({
  overview,
  actions,
  onChange,
  openView,
  openEntry,
  loaded,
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
  openEntry?: (id: string) => void;
  /** The page's own read of the accounts, so they are read once. */
  loaded?: ReturnType<typeof useAdAccounts>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connected = overview.adProviders.length > 0;
  const metaConnected = overview.adProviders.includes("meta_ads");
  const entries = generatedAds(overview);
  const metaEntries = entries.filter(
    (entry) => channelKey(entry.channel) === "meta_ads",
  );
  const [selected, setSelected] = useState("");
  const selectedEntry = metaEntries.find((entry) => entry.id === selected);
  const own = useAdAccounts(connected && !loaded, actions.loadAdCampaigns);
  const { value: accounts, loading, failed, reload } = loaded ?? own;
  const campaigns =
    accounts?.flatMap(({ account, campaigns }) =>
      campaigns.map((campaign) => ({
        account,
        campaign,
        entry: entries.find(
          ({ adCampaign }) =>
            adCampaign?.accountId === account.id &&
            adCampaign.campaignId === campaign.id,
        ),
      })),
    ) ?? [];
  const missing = entries.filter(
    (entry) =>
      entry.adCampaign && !campaigns.some((row) => row.entry === entry),
  );
  const unavailable =
    failed ||
    (connected && accounts?.length === 0) ||
    accounts?.some((account) => account.failed);

  return (
    <section className="card paid-panel">
      <div className="ads-actions">
        {openEntry ? (
          <h2 className="grow">Campaigns</h2>
        ) : (
          <h3 className="grow">Ads</h3>
        )}
        {openEntry ? (
          <span className="note">Last 7 days</span>
        ) : (
          <ViewLink view="ads" open={openView}>
            Manage ads
          </ViewLink>
        )}
      </div>
      {!openEntry ? (
        <WeeklySearch overview={overview} actions={actions} />
      ) : null}
      {!connected ? (
        <p className="muted">
          {META_ADS_OFFERED
            ? "Set up Google ads or connect Meta Ads in"
            : "Set up Google ads in"}{" "}
          <ViewLink view="channels" open={openView}>
            Channels
          </ViewLink>{" "}
          and their numbers show here.
        </p>
      ) : loading ? (
        <p className="muted" role="status">
          Reading your ad accounts…
        </p>
      ) : !campaigns.length ? (
        !unavailable && (!openEntry || !missing.length) ? (
          <p className="muted">No campaigns yet.</p>
        ) : null
      ) : (
        <ul className="list">
          {campaigns.map(({ account, campaign, entry }) => (
            <li
              key={JSON.stringify([account.id, campaign.id])}
              className="crow"
            >
              <span className="grow">
                <b>{campaign.name}</b>
                <br />
                {openEntry ? (
                  <span className="note">
                    {account.provider === "meta_ads" ? "Meta" : "Google Ads"} ·{" "}
                    {account.name}
                    {campaign.dailyBudget !== null
                      ? " · " +
                        money(campaign.dailyBudget, account.currency) +
                        " a day"
                      : null}
                    <br />
                  </span>
                ) : null}
                <span className="note num">
                  {account.provider === "google_ads" &&
                  campaign.impressions === 0 &&
                  !campaign.spend &&
                  !campaign.clicks ? (
                    "No numbers yet. Google can report spend up to three days late."
                  ) : (
                    <>
                      {money(campaign.spend, account.currency)} spent ·{" "}
                      {openEntry
                        ? campaign.impressions.toLocaleString("en") +
                          " impressions · "
                        : null}
                      {campaign.clicks} clicks
                      {campaign.ctr === null
                        ? ""
                        : ` · ${(campaign.ctr * 100).toFixed(2)}% CTR`}
                      {campaign.conversions === null
                        ? ""
                        : ` · ${campaign.conversions} sign-ups or sales`}
                      {openEntry ? null : " · last 7 days"}
                    </>
                  )}
                  {campaign.endDate ? ` · Ends ${campaign.endDate} UTC` : null}
                  {campaign.reviewStatus === "in_review" ||
                  campaign.reviewStatus === "pending"
                    ? " · Under review"
                    : campaign.reviewStatus === "rejected" ||
                        campaign.reviewStatus === "with_issues"
                      ? " · Review required"
                      : null}
                </span>
              </span>
              <span className="state">{campaignStatus[campaign.status]}</span>
              {openEntry && entry ? (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`Review ad: ${entry.title}`}
                  onClick={() => openEntry(entry.id)}
                >
                  Review ad
                </button>
              ) : null}
              {campaign.status === "ACTIVE" ||
              (campaign.status === "PAUSED" &&
                account.provider === "google_ads" &&
                campaign.reviewStatus !== "rejected" &&
                campaign.reviewStatus !== "with_issues" &&
                managedBudget(overview.approvedStrategy?.ads) > 0) ? (
                <button
                  type="button"
                  className="button button-secondary button-small"
                  aria-label={`${campaign.status === "ACTIVE" ? "Pause" : "Resume"} ${campaign.name}`}
                  disabled={pending || !overview.viewerCanApprove}
                  onClick={async () => {
                    setPending(true);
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
                    setPending(false);
                    setError(result.error);
                    if (result.overview) {
                      onChange(result.overview);
                      reload();
                    }
                  }}
                >
                  {campaign.status === "ACTIVE" ? "Pause" : "Resume"}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {unavailable ? (
        <div className="ads-actions" role="alert">
          <span className="note">Some campaigns couldn't load.</span>
          <button
            type="button"
            className="button button-secondary button-small"
            onClick={reload}
          >
            Try again
          </button>
        </div>
      ) : null}
      {openEntry && !loading && missing.length ? (
        <AdEntries entries={missing} openEntry={openEntry} />
      ) : null}
      {!openEntry && metaConnected && overview.viewerCanApprove ? (
        <div className="paid-panel">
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
                    reload();
                  }}
                />
              ) : null}
            </>
          ) : (
            <p className="note">
              {META_ADS_OFFERED
                ? `Ask ${AGENT_NAME} for a Meta ad in Calendar to review it here.`
                : "New Meta ads are not available yet."}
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
