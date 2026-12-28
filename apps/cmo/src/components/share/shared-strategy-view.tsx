"use client";

import "../onboarding/onboarding.css";
import "./shared-strategy.css";

import type { CmoOverview, SharedCmoStrategy } from "@sokosumi/core-client";
import { ArrowUpRight } from "lucide-react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { useRef, useState } from "react";
import { EntrySheet } from "../entry-sheet";
import { Logo } from "../logo";
import { planTabAfterKey } from "../onboarding/plan-step";
import {
  MonthPanel,
  PlanPanel,
  type PlanTab,
  planTabs,
  ResultsPanel,
} from "../onboarding/plan-tabs";
import { StrategyDeck } from "../onboarding/strategy-deck";
import { GoalBlock } from "../onboarding/tiles";
import { outcomeLine } from "../strategy-reveal";

type Strategy = SharedCmoStrategy["strategy"];
type Entry = Strategy["calendar"][number];

function firstClause(text: string): string {
  const clause = text.split(/[,;.]/)[0]?.trim() ?? text;
  return clause || text;
}

function safeWebsiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * Builds the read-only subset of `CmoOverview` read by `StrategyDeck` and
 * `PlanPanel` so the public share view renders the exact same interactive
 * 6-slide Strategy Deck without any private workspace data.
 */
function toReadOnlyOverview(data: SharedCmoStrategy): CmoOverview {
  // biome-ignore lint/plugin/no-double-cast: Existing double cast; repo-conventions.test.mjs keeps the count from growing.
  return {
    projectId: "",
    roomId: "",
    businessName: data.businessName,
    websiteUrl: data.websiteUrl,
    hiredAt: null,
    billing: {
      tier: null,
      status: null,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      hasTesterCredits: false,
      maySkipSubscription: false,
      viewerCanManage: false,
      vipFreeMonth: false,
    },
    subscriptionActive: false,
    viewerCanApprove: false,
    work: null,
    activity: null,
    brandVisual: null,
    projectLogo: null,
    presenterSet: false,
    upgrade: null,
    onboardingStep: "strategy",
    routines: [],
    timeZone: "UTC",
    brandBrain: {
      summary: data.brandSummary ?? "",
      voice: { tone: "", do: [], dont: [], examples: [] },
      audience: [],
      products: [],
      offers: [],
      competitors: [],
      alternatives: data.alternatives,
      channels: [],
      profile: {},
      questions: [],
      ...(data.gtmModel ? { gtmModel: data.gtmModel } : {}),
    },
    brandBrainUpdatedAt: null,
    brandBrainConfirmedAt: null,
    brandMedia: null,
    strategy: data.strategy,
    strategyShort: null,
    approvedStrategy: data.approved ? data.strategy : null,
    strategyVersion: data.approved
      ? {
          id: "shared",
          approvedAt: data.createdAt,
          createdAt: data.createdAt,
        }
      : null,
    strategyVersions: [],
    channels: [],
    tiktokEnabled: false,
    mailingList: null,
    measurement: [],
    ads: [],
    media: [],
    postRevisions: {},
    waitingByChannel: {},
    production: null,
    reports: [],
    pendingApprovals: [],
    upNext: [],
  } as unknown as CmoOverview;
}

interface SharedStrategyViewProps {
  data: SharedCmoStrategy;
}

/** Public, read-only Strategy Deck view shared from CMO.XYZ. */
export function SharedStrategyView({ data }: SharedStrategyViewProps) {
  const overview = toReadOnlyOverview(data);
  const { strategy } = data;
  const tabs = planTabs(strategy);
  const [tab, selectTab] = useState<PlanTab>("plan");
  const activeTab: PlanTab = tabs.some((candidate) => candidate.id === tab)
    ? tab
    : "plan";
  const [full, setFull] = useState(false);
  const [open, setOpen] = useState<Entry | null>(null);
  const fullHead = useRef<HTMLHeadingElement>(null);

  const sentence = strategy.idea?.sentence ?? strategy.summary;
  const goal = outcomeLine(strategy) || firstClause(sentence);
  const websiteHref = safeWebsiteUrl(data.websiteUrl);

  return (
    <div className="share-page">
      <header className="shared-head">
        <div className="shared-head-inner">
          <div className="share-brand">
            <a href="https://www.cmo.xyz" aria-label="CMO.XYZ">
              <Logo lockup="stacked" />
            </a>
            <span className="tag">Shared strategy</span>
          </div>
          <a
            href="https://www.cmo.xyz"
            className="button button-small"
            target="_blank"
            rel="noopener noreferrer"
          >
            Try Cuso for your business
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </header>

      <main className="share-main">
        <div className="share-intro">
          <h1 className="share-intro-title">
            Marketing strategy for {data.businessName}
          </h1>
          {websiteHref ? (
            <a
              href={websiteHref}
              className="share-brand-link"
              target="_blank"
              rel="noopener noreferrer"
            >
              {data.businessName}
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          ) : null}
        </div>

        <section className="ob-plan">
          <div className="ob-plan-body">
            <GoalBlock label="The goal" headline goal={goal} />

            <StrategyDeck
              overview={overview}
              strategy={strategy}
              goal={goal}
              onOpenEntry={setOpen}
              onOpenFull={
                full
                  ? undefined
                  : () => {
                      setFull(true);
                      fullHead.current?.scrollIntoView({ behavior: "smooth" });
                    }
              }
            />

            <div className="ob-fullplan" data-open={full}>
              <h2 ref={fullHead} className="ob-fullplan-head">
                <button
                  type="button"
                  aria-expanded={full}
                  aria-controls="share-fullplan-body"
                  onClick={() => setFull(!full)}
                >
                  <span>The full strategy</span>
                  <span className="ob-small">
                    {tabs.map((candidate) => candidate.label).join(" · ")}
                  </span>
                </button>
              </h2>
              <MotionConfig reducedMotion="user">
                <motion.div
                  id="share-fullplan-body"
                  className="ob-fullplan-body"
                  inert={!full}
                  initial={false}
                  animate={{ height: full ? "auto" : 0, opacity: full ? 1 : 0 }}
                  transition={{ type: "spring", bounce: 0, duration: 0.5 }}
                >
                  <div className="ob-tabs" role="tablist" aria-label="Strategy">
                    {tabs.map((candidate, index) => (
                      <button
                        key={candidate.id}
                        id={`share-tab-${candidate.id}`}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === candidate.id}
                        aria-controls={`share-tabpanel-${candidate.id}`}
                        tabIndex={activeTab === candidate.id ? 0 : -1}
                        onClick={() => selectTab(candidate.id)}
                        onKeyDown={(event) => {
                          const next = planTabAfterKey(
                            event,
                            index,
                            tabs.length,
                          );
                          if (next === null) return;
                          event.preventDefault();
                          const nextTab = tabs[next];
                          if (!nextTab) return;
                          selectTab(nextTab.id);
                          document
                            .getElementById(`share-tab-${nextTab.id}`)
                            ?.focus();
                        }}
                      >
                        {candidate.label}
                      </button>
                    ))}
                  </div>
                  <div
                    className="ob-tabpanel"
                    role="tabpanel"
                    id={`share-tabpanel-${activeTab}`}
                    aria-labelledby={`share-tab-${activeTab}`}
                  >
                    {activeTab === "plan" ? (
                      <PlanPanel overview={overview} strategy={strategy} />
                    ) : activeTab === "month" ? (
                      <MonthPanel
                        strategy={strategy}
                        onOpen={setOpen}
                        pending={!data.approved}
                      />
                    ) : (
                      <ResultsPanel
                        strategy={strategy}
                        approved={data.approved}
                        hasShopify={false}
                      />
                    )}
                  </div>
                </motion.div>
              </MotionConfig>
            </div>
          </div>

          <AnimatePresence>
            {open ? (
              <EntrySheet entry={open} onClose={() => setOpen(null)} />
            ) : null}
          </AnimatePresence>
        </section>
      </main>
    </div>
  );
}
