"use client";

import type { ProjectSeoMonitor } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { ScheduleWhen } from "@/lib/schedules/schedule-when";
import {
  type SearchConsoleWarning,
  seoSearchConsoleWarning,
} from "@/lib/seo/search-console-warning";
import {
  seoMonitorRuleBelowReleased,
  seoMonitorRuleOf,
  seoMonitorTooOften,
  seoMonitorWhen,
} from "./seo-monitor-model";
import type { SeoWorkspaceModel } from "./use-seo-workspace";

export type SeoMonitorStateAction = "pause" | "resume" | "end";
export type SeoMonitorBusyAction = "save" | "runNow" | SeoMonitorStateAction;

/** One monitor row: its commands and the state of its inline rule editor. */
export function useSeoMonitor(
  model: SeoWorkspaceModel,
  monitor: ProjectSeoMonitor,
) {
  const t = useTranslations("App.Seo.monitor");
  const [when, setWhen] = useState<ScheduleWhen | null>(null);
  const [warning, setWarning] = useState<SearchConsoleWarning>();
  const [busy, setBusy] = useState<SeoMonitorBusyAction | null>(null);
  const rule = when ? seoMonitorRuleOf(when) : null;
  const belowReleased = rule
    ? seoMonitorRuleBelowReleased(rule, monitor.releasedCount)
    : false;
  return {
    pending: model.pending,
    busy,
    editing: when !== null,
    when,
    setWhen,
    /** The edit can be saved: a complete rule that keeps the Runs the monitor already made. */
    canSave: rule !== null && !belowReleased,
    belowReleased,
    tooOften: when ? seoMonitorTooOften(when) : false,
    startEdit: () =>
      setWhen(seoMonitorWhen(monitor.rule, monitor.rule.timezone)),
    cancelEdit: () => setWhen(null),
    async save() {
      if (!rule || belowReleased) return;
      setBusy("save");
      try {
        const saved = await model.execute(
          {
            kind: "monitor_update",
            monitorId: monitor.id,
            expectedRevision: monitor.revision,
            rule,
          },
          t("done.update"),
        );
        if (saved) setWhen(null);
      } finally {
        setBusy(null);
      }
    },
    changeState: async (action: SeoMonitorStateAction) => {
      setBusy(action);
      try {
        return await model.execute(
          { kind: "monitor_state", monitorId: monitor.id, action },
          t(`done.${action}`),
        );
      } finally {
        setBusy(null);
      }
    },
    warning,
    cancelRun: () => setWarning(undefined),
    runNow: async (
      decision?:
        | { allowLimitedAudit: true }
        | { searchConsolePropertyId: string; analyticsPropertyId?: string },
    ) => {
      if (model.pending || (decision && !warning)) return;
      setBusy("runNow");
      let coverageRefused = false;
      try {
        await model.execute(
          {
            kind: "monitor_run_now",
            monitorId: monitor.id,
            expectedRevision: monitor.revision,
            ...decision,
          },
          t("done.runNow"),
          ({ kind }) => {
            const reason = seoSearchConsoleWarning(kind);
            if (!reason || monitor.kind !== "audit_full") return false;
            coverageRefused = true;
            setWarning(reason);
            return true;
          },
        );
        if (!coverageRefused) setWarning(undefined);
      } finally {
        setBusy(null);
      }
    },
  };
}
