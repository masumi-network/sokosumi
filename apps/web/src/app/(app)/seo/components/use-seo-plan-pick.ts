"use client";

import { useState } from "react";

/**
 * The report a reader picked in the plan Select. A plan picked for another timeline day would drift from the header
 * and the Actions badge, so a new timeline `to` drops the pick and the plan of that day shows.
 */
export function useSeoPlanPick(to: string | null) {
  const [pickedPlanId, setPickedPlanId] = useState<string | null>(null);
  const [pickedFor, setPickedFor] = useState(to);
  if (pickedFor !== to) {
    setPickedFor(to);
    setPickedPlanId(null);
  }
  return { pickedPlanId, setPickedPlanId };
}
