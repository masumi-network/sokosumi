"use client";

import { useState } from "react";
import type { WatchActions } from "../../../components/competitor-watch";
import { Onboarding } from "../../../components/onboarding";
import { inertOnboardingActions } from "../../../components/onboarding/actions";
import { OnboardingFlow } from "../../../components/onboarding/flow";
import { SpendingStep } from "../../../components/onboarding/spending-step";
import { stepIndex } from "../../../components/onboarding/step";
import { StepMarkers } from "../../../components/onboarding/step-markers";
import type {
  ManagedGoogleAds,
  ManagedGoogleState,
} from "../../../lib/managed-google";
import { cmoPlans } from "../../../test-fixtures/cmo";
import { competitors } from "../app/competitors-fixture";
import { type Screen, screenOverview } from "./fixtures";

const initialAds: ManagedGoogleState = {
  status: "new",
  monthlyCapCents: null,
  tracking: false,
};

function adPreview(): ManagedGoogleAds {
  let state = initialAds;
  return async (input) => {
    if (input.action === "limit")
      state = { ...state, monthlyCapCents: input.monthlyCapCents };
    else if (input.action === "tracking")
      state = { ...state, tracking: input.enabled };
    else if (input.action !== "refresh")
      return {
        state: null,
        error:
          "Use sample data only. Applications are disabled in this preview.",
      };
    return { state, error: null };
  };
}

const kept = async () => ({ competitors, error: null });

/** The Brand step's watch list over the Competitors tab's fixture. */
const watchedCompetitors: WatchActions = {
  loadCompetitors: async () => competitors,
  addCompetitor: kept,
  updateCompetitor: kept,
  removeCompetitor: kept,
};

interface FixtureScreenProps {
  screen: Screen;
}

/** One onboarding screen over fixture data, for looking at without Core. */
export function FixtureScreen({ screen }: FixtureScreenProps) {
  const [spending, setSpending] = useState(screen === "spending");
  const [managedGoogleAds] = useState(adPreview);
  const [started, setStarted] = useState(false);
  if (screen === "hire" && !started) {
    return (
      <Onboarding
        onboard={async (previous) => {
          setStarted(true);
          return previous;
        }}
        websiteUrl="acme.io"
      />
    );
  }
  const overview = screenOverview(screen === "hire" ? "reading" : screen);
  if (spending) {
    const current = stepIndex("spending");
    return (
      <div className="ob">
        <main className="ob-main">
          <SpendingStep
            overview={overview}
            managedGoogleAds={managedGoogleAds}
            next="Subscribe"
            onContinue={() => setSpending(false)}
          />
        </main>
        <footer className="ob-foot">
          <StepMarkers current={current} reached={current} />
        </footer>
      </div>
    );
  }
  return (
    <OnboardingFlow
      overview={overview}
      messages={[]}
      // The Brand screen shows its questions-left line when they were skipped.
      skipped={screen === "brand" ? ["questions"] : []}
      plans={cmoPlans.map((plan) =>
        plan.interval === "month"
          ? { ...plan, maxAdBudgetCents: 250000 }
          : plan,
      )}
      returnedFromCheckout={screen === "subscribe-confirming"}
      actions={{
        ...inertOnboardingActions(overview),
        competitors: watchedCompetitors,
        // Preview only: the Strategy bar shows its share link without Core.
        shareStrategy: async () => ({
          shareUrl: "https://app.cmo.xyz/share/preview",
          error: null,
        }),
        // Preview only: the switch moves without Core.
        setChannelMode: async (channel, mode) => ({
          overview: {
            ...overview,
            channelReviews: mode === "auto" ? {} : { [channel]: "always" },
          },
          error: null,
        }),
        managedGoogleAds,
      }}
    />
  );
}
