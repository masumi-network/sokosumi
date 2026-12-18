"use client";

import type { CmoOverview } from "@sokosumi/core-client";
import type { ManagedGoogleAds } from "../../lib/managed-google";
import { CusoVideo } from "../cuso-video";
import { ManagedGoogle } from "../managed-google";

interface SpendingStepProps {
  onLimit?: (amount: number) => void;
  overview: CmoOverview;
  managedGoogleAds?: ManagedGoogleAds;
  onContinue: () => void;
  next: "Subscribe" | "Launch";
}

export function SpendingStep({
  onLimit,
  overview,
  managedGoogleAds,
  onContinue,
  next,
}: SpendingStepProps) {
  return (
    <section>
      <div className="ob-lead">
        <CusoVideo clip="point" fallback="pointing" size={72} />
        <h1 className="ob-h1">Ad spending</h1>
        <p className="muted">
          Optional. You can subscribe without ads and set them up later.
        </p>
      </div>
      <ManagedGoogle
        overview={overview}
        managedGoogleAds={managedGoogleAds}
        onboarding={{ onContinue, next, onLimit }}
      />
    </section>
  );
}
