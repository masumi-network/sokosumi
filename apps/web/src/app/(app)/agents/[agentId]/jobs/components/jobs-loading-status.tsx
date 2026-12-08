"use client";

import { useTranslations } from "next-intl";

import {
  LoadingStatus,
  LoadingStatusRegion,
} from "@/components/loading-status";

const STATUS_ID = "agent-loading-status";

/** The agent pages' one loading announcement, mounted with the agent layout. */
export function AgentLoadingStatusRegion() {
  return <LoadingStatusRegion id={STATUS_ID} />;
}

/**
 * Writes the label into the agent layout's region while its skeleton is
 * mounted. Stays sync: no cookies, `connection()` or server i18n (Instant Nav).
 */
export function JobsLoadingStatus({ label }: { label: "jobs" | "job" }) {
  const t = useTranslations("App.Agents.Jobs.Loading");
  return <LoadingStatus label={t(label)} regionId={STATUS_ID} />;
}
