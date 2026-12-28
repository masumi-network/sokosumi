import type { CmoOverview } from "@sokosumi/core-client";

/**
 * Hiring steps the person moved past without doing them: the accounts
 * ("Continue" without a connection) and Cuso's questions about the brand
 * ("Skip for now"). Only CMO's screens need them, so CMO keeps them in its
 * own cookie per Cuso's Project and Sokosumi stores nothing (ADR 0062).
 */
export type SkippedStep = "accounts" | "questions";

/** A year: a new device costs one repeated click. */
export const SKIPPED_STEPS_MAX_AGE = 60 * 60 * 24 * 365;

export function skippedStepsCookie(projectId: string): string {
  return `cmo-skipped-${projectId}`;
}

export function readSkippedSteps(value: string | undefined): SkippedStep[] {
  return (value ?? "")
    .split(",")
    .filter(
      (step): step is SkippedStep =>
        step === "accounts" || step === "questions",
    );
}

/**
 * Core's step, read from the data, moved past the accounts the person
 * finished without a connection (a plan with no network to connect): done,
 * since Core only reaches the accounts once Cuso is paid for or holds Tester
 * credits (ADR 0068), and nothing skips the checkout. Posting by hand is
 * past the accounts on every device: Launch saved it in Core, and the morning
 * email's post link opens on a phone that never saw Launch. Skipped questions
 * only change CMO's own screens.
 */
export function withSkippedSteps<
  T extends Pick<CmoOverview, "onboardingStep"> &
    Partial<Pick<CmoOverview, "postingMode">>,
>(overview: T, skipped: readonly SkippedStep[]): T {
  if (
    overview.onboardingStep === "accounts" &&
    (skipped.includes("accounts") || overview.postingMode === "self")
  ) {
    return { ...overview, onboardingStep: "done" };
  }
  return overview;
}
