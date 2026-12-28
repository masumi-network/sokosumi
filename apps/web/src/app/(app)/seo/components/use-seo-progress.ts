import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useState } from "react";

// A poll can time out, or an older filtered workspace can arrive after a newer
// checkpoint. Keep only the current viewer's active Task, never its other data.
export function useSeoProgress(
  result: { data?: ProjectSeoWorkspace; isPlaceholderData?: boolean },
  initial: ProjectSeoWorkspace,
  viewer: string,
) {
  const data = result.data ?? initial;
  const check = data.activeCheck;
  const key =
    check?.status === "running" && check.taskId && !check.needsAttention
      ? JSON.stringify([viewer, check.analysisId, check.taskId])
      : null;
  const progress = key ? check?.progress : null;
  const [last, setLast] = useState({ key, progress });
  if (
    (key !== last.key && !!result.data && !result.isPlaceholderData) ||
    (key === last.key &&
      (progress?.percent ?? 0) > (last.progress?.percent ?? 0))
  ) {
    setLast({ key, progress });
  } else if (
    key &&
    key === last.key &&
    check &&
    last.progress &&
    (progress?.percent ?? 0) < last.progress.percent
  ) {
    return { ...data, activeCheck: { ...check, progress: last.progress } };
  }
  return data;
}
