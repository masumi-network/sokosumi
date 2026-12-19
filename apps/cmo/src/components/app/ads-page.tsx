"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { generatedAds } from "../../lib/ads";
import { AGENT_NAME } from "../../lib/agent";
import type { View } from "../../lib/views";
import { type AdActions, money, WeeklySearch } from "../ads";
import { ManagedGoogle } from "../managed-google";
import { AdEntries } from "./ad-entries";
import { AdsPanel } from "./ads-panel";
import type { CmoAppActions } from "./cmo-app";
import { PageLead } from "./page-lead";
import { StrategyBudget } from "./strategy-budget";
import { ViewLink } from "./view-link";

export function AdsPage({
  overview,
  actions,
  setAdBudget,
  onChange,
  openEntry,
  openView,
}: {
  overview: CmoOverview;
  actions: AdActions;
  setAdBudget: CmoAppActions["setAdBudget"];
  onChange: (overview: CmoOverview) => void;
  openEntry: (id: string) => void;
  openView: (view: View) => void;
}) {
  const budget = overview.approvedStrategy?.ads;
  const drafts = generatedAds(overview).filter((entry) => !entry.adCampaign);
  return (
    <>
      <PageLead
        kicker="Advertising"
        title="Ads"
        line={
          budget?.monthly
            ? `Approved budget of ${money(budget.monthly, budget.currency)} a month.`
            : "No ad budget approved."
        }
      />
      <div className="page-body">
        <section className="card ads-panel">
          <div className="ads-actions">
            <h2 className="grow">Drafts</h2>
            <ViewLink view="channels" open={openView}>
              Ad accounts
            </ViewLink>
          </div>
          {drafts.length ? (
            <AdEntries entries={drafts} openEntry={openEntry} />
          ) : (
            <p className="muted">
              No drafts yet. Ask {AGENT_NAME} in{" "}
              <ViewLink view="chat" open={openView}>
                Chat
              </ViewLink>{" "}
              for a Google Search or Meta ad.
            </p>
          )}
        </section>
        <ManagedGoogle
          overview={overview}
          managedGoogleAds={actions.managedGoogleAds}
        />
        <StrategyBudget
          overview={overview}
          setAdBudget={setAdBudget}
          onChange={onChange}
          openView={openView}
        />
        <AdsPanel
          overview={overview}
          actions={actions}
          onChange={onChange}
          openView={openView}
          openEntry={openEntry}
        />
        <WeeklySearch overview={overview} actions={actions} />
        <p className="note">
          Your Google Ads balance is separate from your CMO plan. You pay Meta
          directly.
        </p>
      </div>
    </>
  );
}
