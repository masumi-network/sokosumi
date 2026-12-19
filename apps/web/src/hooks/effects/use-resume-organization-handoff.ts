"use client";

import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Syncs the Better Auth session with the organization setup created: when
 * the session has no workspace in scope on mount (a reload before setup's
 * handoff), calls `onResume` once to activate the organization and leave.
 */
export function useResumeOrganizationHandoff(
  organizationId: string | null,
  onResume: (organizationId: string) => void,
): void {
  const resumedRef = useRef(false);
  const resume = useEffectEvent(onResume);

  useEffect(() => {
    if (!organizationId || resumedRef.current) return;
    resumedRef.current = true;
    resume(organizationId);
  }, [organizationId]);
}
