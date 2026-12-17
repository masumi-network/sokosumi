"use client";

import { useTranslations } from "next-intl";

import {
  LoadingStatus,
  LoadingStatusRegion,
} from "@/components/loading-status";

const STATUS_ID = "agent-loading-status";

/**
 * The agent pages' one loading announcement, mounted empty with the agent
 * layout so it stands before any skeleton writes into it. A live region
 * inserted with its text is announced inconsistently.
 */
export function AgentLoadingStatusRegion() {
  return <LoadingStatusRegion id={STATUS_ID} />;
}

/**
 * Writes the label into the standing region while its skeleton is mounted,
 * and clears it when the skeleton goes. On a server render, and on a first
 * client render before the region is in the DOM, it writes nothing; React
 * re-reads the region after commit and writes then. Stays sync: no
 * cookies, `connection()` or server i18n (Instant Nav).
 */
export function JobsLoadingStatus({ label }: { label: "jobs" | "job" }) {
  const t = useTranslations("App.Agents.Jobs.Loading");
  return <LoadingStatus label={t(label)} regionId={STATUS_ID} />;
}
