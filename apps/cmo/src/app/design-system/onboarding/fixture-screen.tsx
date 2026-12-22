"use client";

import { useState } from "react";
import type { WatchActions } from "../../../components/competitor-watch";
import { Onboarding } from "../../../components/onboarding";
import { inertOnboardingActions } from "../../../components/onboarding/actions";
import { OnboardingFlow } from "../../../components/onboarding/flow";
import { cmoPlans } from "../../../test-fixtures/cmo";
import { competitors } from "../app/competitors-fixture";
import { type Screen, screenOverview } from "./fixtures";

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
  return (
    <OnboardingFlow
      overview={overview}
      messages={[]}
      // The Brand screen shows its questions-left line when they were skipped.
      skipped={screen === "brand" ? ["questions"] : []}
      plans={cmoPlans}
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
        // Preview only: Launch's who-posts choice saves without Core.
        setPostingMode: async (postingMode) => ({
          overview: { ...overview, postingMode },
          error: null,
        }),
      }}
    />
  );
}
