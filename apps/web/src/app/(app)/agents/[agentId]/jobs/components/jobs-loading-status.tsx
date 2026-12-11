"use client";

import { useTranslations } from "next-intl";

import {
  LoadingStatus,
  LoadingStatusRegion,
} from "@/components/loading-status";

const STATUS_ID = "agent-loading-status";

/** The agent pages' standing loading announcement (see `LoadingStatusRegion`). */
export function AgentLoadingStatusRegion() {
  return <LoadingStatusRegion id={STATUS_ID} />;
}

/**
 * Announces the jobs loading while its skeleton is mounted. Stays sync: no
 * cookies, `connection()` or server i18n (Instant Nav).
 */
export function JobsLoadingStatus({ label }: { label: "jobs" | "job" }) {
  const t = useTranslations("App.Agents.Jobs.Loading");
  return <LoadingStatus regionId={STATUS_ID} text={t(label)} />;
}
