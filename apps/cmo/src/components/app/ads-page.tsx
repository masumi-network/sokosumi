"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import { META_ADS_OFFERED } from "@sokosumi/utils";
import { generatedAds, managedBudget } from "../../lib/ads";
import { AGENT_NAME } from "../../lib/agent";
import type { View } from "../../lib/views";
import { type AdActions, money, WeeklySearch } from "../ads";
import { ManagedGoogle } from "../managed-google";
import { AdEntries } from "./ad-entries";
import { AdsPanel, useAdAccounts } from "./ads-panel";
import type { CmoAppActions } from "./cmo-app";
import { MetaBudget } from "./meta-budget";
import { PageLead } from "./page-lead";
import { StrategyBudget, StrategyBudgetStatus } from "./strategy-budget";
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
  const budget = managedBudget(overview.approvedStrategy?.ads);
  const loaded = useAdAccounts(
    overview.adProviders.length > 0,
    actions.loadAdCampaigns,
  );
  const drafts = generatedAds(overview).filter((entry) => !entry.adCampaign);
  const metas =
    loaded.value
      ?.map(({ account }) => account)
      .filter((account) => account.provider === "meta_ads") ?? [];
  // Several accounts each carry their own budget: the cards below say it.
  const meta = metas.length === 1 ? metas[0] : null;
  const metaLine = !meta
    ? ""
    : meta.monthlyBudget
      ? ` Meta budget of ${money(meta.monthlyBudget, meta.currency)} a month.`
      : " No Meta budget set, so Meta ads will not launch.";
  return (
    <>
      <PageLead
        kicker="Advertising"
        title="Ads"
        line={
          (budget
            ? `Fully managed budget of ${money(budget, "USD")} a month.`
            : "No fully managed ad budget approved.") + metaLine
        }
      />
      <div className="page-body">
        <AdsPanel
          overview={overview}
          actions={actions}
          onChange={onChange}
          openView={openView}
          openEntry={openEntry}
          loaded={loaded}
        />
        <section className="card paid-panel">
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
              for a Google Search{META_ADS_OFFERED ? " or Meta" : ""} ad.
            </p>
          )}
        </section>
        <div className="budget-pair">
          <div className="budget-managed">
            <ManagedGoogle
              overview={overview}
              managedGoogleAds={actions.managedGoogleAds}
              budget={{
                set: setAdBudget,
                onChange,
                status: <StrategyBudgetStatus overview={overview} />,
                card: (
                  <StrategyBudget
                    overview={overview}
                    setAdBudget={setAdBudget}
                    onChange={onChange}
                    openView={openView}
                  />
                ),
              }}
            />
          </div>
          <MetaBudget
            overview={overview}
            accounts={loaded.value}
            loading={loaded.loading}
            setMetaAdBudget={actions.setMetaAdBudget}
            onChange={onChange}
            onSaved={loaded.reload}
            openView={openView}
          />
        </div>
        <WeeklySearch overview={overview} actions={actions} />
        <p className="note">
          Your balance for fully managed ads is separate from your CMO plan.
          {META_ADS_OFFERED || overview.adProviders.includes("meta_ads")
            ? " You pay Meta directly."
            : ""}
        </p>
      </div>
    </>
  );
}
