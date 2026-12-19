"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { generatedAds } from "../../lib/ads";
import { AGENT_NAME } from "../../lib/agent";
import type { View } from "../../lib/views";
import { type AdActions, money, WeeklySearch } from "../ads";
import { ManagedGoogle } from "../managed-google";
import { AdEntries } from "./ad-entries";
import { AdsPanel } from "./ads-panel";
import { PageLead } from "./page-lead";
import { ViewLink } from "./view-link";

export function AdsPage({
  overview,
  actions,
  onChange,
  openEntry,
  openView,
}: {
  overview: CmoOverview;
  actions: AdActions;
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
      >
        <ViewLink
          className="button button-secondary"
          view="budget"
          open={openView}
        >
          Ad budget
        </ViewLink>
      </PageLead>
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
        <AdsPanel
          overview={overview}
          actions={actions}
          onChange={onChange}
          openView={openView}
          openEntry={openEntry}
        />
        <WeeklySearch overview={overview} actions={actions} />
      </div>
    </>
  );
}
