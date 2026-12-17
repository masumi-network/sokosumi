"use client";

import { useEffect, useRef } from "react";
import { recordTaskViewedAction } from "@/lib/actions/coworker-grants/action";

/**
 * Records that the Task Owner opened the Task Detail page so Core can suppress
 * redundant 24h pre-expiry Masumi dispute reminders when the owner has already
 * reviewed the paid work.
 */
export function useRecordTaskView(taskId: string, shouldRecord: boolean): void {
  const recordedTaskIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!shouldRecord || recordedTaskIdRef.current === taskId) {
      return;
    }
    recordedTaskIdRef.current = taskId;
    void recordTaskViewedAction({ taskId }).catch(() => {
      // Best-effort view beacon; never interrupt Task Detail.
    });
  }, [taskId, shouldRecord]);
}
