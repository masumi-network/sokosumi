"use client";

import { useEffect } from "react";
import {
  rememberSidebarDestination,
  type SidebarDestinationScope,
} from "@/app/components/sidebar/components/sidebar-destination-memory";
import type { SidebarSection } from "@/app/components/sidebar/components/sidebar-sections";

/** Synchronizes the committed sidebar destination with workspace-scoped localStorage. */
export function useRememberSidebarDestination(
  scope: SidebarDestinationScope | undefined,
  destination: { group: SidebarSection; key: string } | undefined,
) {
  const userId = scope?.userId;
  const organizationId = scope?.organizationId ?? null;
  const group = destination?.group;
  const key = destination?.key;

  useEffect(() => {
    if (userId && group && key) {
      rememberSidebarDestination({ userId, organizationId }, group, key);
    }
  }, [userId, organizationId, group, key]);
}
