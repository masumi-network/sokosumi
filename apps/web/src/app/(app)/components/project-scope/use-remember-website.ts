"use client";

import { useCoreNetwork } from "@/contexts/core-network-context";
import { createVisitLog } from "@/hooks/visit-log";
import { useSession } from "@/lib/auth/auth.client";

function websiteOrigin(value: unknown): string | null {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  return url.origin;
}

// Keep one editable suggestion, never a path, query, credentials or audit details.
const websites = createVisitLog<string>({
  prefix: "sokosumi.website.v1",
  cap: 1,
  parseItem: websiteOrigin,
  keyOf: (origin) => origin,
});

function useWebsiteScope() {
  const { data: session, isPending, error } = useSession();
  const network = useCoreNetwork();
  if (!session || isPending || error) return null;
  return {
    userId: `${network}:${session.user.id}`,
    organizationId: session.session.activeOrganizationId ?? null,
  };
}

export function useRememberWebsite() {
  const scope = useWebsiteScope();
  return (url: string) => {
    const origin = websiteOrigin(url);
    if (origin && scope) websites.record(origin, scope);
  };
}

export function useRememberedWebsite() {
  return websites.useLog(useWebsiteScope())[0];
}
