"use client";

import { useState } from "react";
import type { WatchActions } from "../../../components/competitor-watch";
import { Onboarding } from "../../../components/onboarding";
import { inertOnboardingActions } from "../../../components/onboarding/actions";
import { OnboardingFlow } from "../../../components/onboarding/flow";
import {
  type GoogleSource,
  selectedGoogleSources,
} from "../../../lib/google-setup";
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
  const [setup, setSetup] = useState<GoogleSource[] | null>(null);
  if (screen === "hire" && setup === null) {
    return (
      <Onboarding
        onboard={async (previous, form) => {
          setSetup(form.has("skipGoogle") ? [] : selectedGoogleSources(form));
          return previous;
        }}
        websiteUrl="acme.io"
      />
    );
  }
  const screenData = screenOverview(screen === "hire" ? "reading" : screen);
  // Preview only: simulate the chosen approvals without contacting Google.
  const overview = {
    ...screenData,
    measurement: screenData.measurement.map((source) =>
      source.provider !== "shopify" && setup?.includes(source.provider)
        ? { ...source, status: "connected" as const }
        : source,
    ),
  };
  return (
    <OnboardingFlow
      key={setup?.join(",")}
      overview={overview}
      messages={[]}
      // The Brand screen shows its questions-left line when they were skipped.
      skipped={screen === "brand" ? ["questions"] : []}
      plans={cmoPlans}
      returnedFromCheckout={screen === "subscribe-confirming"}
      actions={{
        ...inertOnboardingActions(overview),
        competitors: watchedCompetitors,
        connectMeasurement: async (provider, from, alsoSearchConsole) => {
          if (from !== "research" || provider === "shopify")
            return { url: null, error: "Not available in the preview" };
          setSetup([
            ...(setup ?? []),
            provider,
            ...(alsoSearchConsole ? ["google_search_console" as const] : []),
          ]);
          return { url: null, error: null };
        },
      }}
    />
  );
}
