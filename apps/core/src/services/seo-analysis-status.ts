/**
 * The status a reader sees for a check. Core marks a check completed or failed when its result arrives; until
 * then its Task tells whether it runs or ended without a result. An archived Task frees the check slot, so a check
 * it leaves open never ends: it failed.
 */
export function seoAnalysisStatus(
  stored: string,
  task?: { status: string; archivedAt?: Date | null },
) {
  if (stored === "completed" || stored === "failed") return stored;
  if (task?.archivedAt) return "failed";
  if (task?.status === "FAILED" || task?.status === "CANCELED") return "failed";
  if (task?.status === "RUNNING" || task?.status === "COMPLETED")
    return "running";
  return stored;
}
