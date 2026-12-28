import { readSeoRecording } from "./admin-seo-alerts";
import { workerRecord } from "./admin-seo-worker-record";

/** Only pass a server-resolved Task and the ordinal in its immutable timeline to the worker. */
export async function readAdminSeoStep(id: string, index: number, offset = 0) {
  const run = await readSeoRecording(id);
  const step = run?.timeline.spans[index];
  if (
    !run?.artifactAccess ||
    !run.taskId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(run.taskId) ||
    !step?.snapshot
  )
    return;
  try {
    const json = await workerRecord(run.taskId, index, offset);
    if (!json) return;
    const data = JSON.parse(json);
    if (
      data?.schema !== "seo-audit-step/1" ||
      data.index !== index ||
      (data.offset ?? 0) !== offset ||
      data.span?.snapshot !== step.snapshot ||
      data.span.step !== step.step ||
      data.span.page !== step.page ||
      data.span.startMs !== step.startMs ||
      data.span.endMs !== step.endMs
    )
      return;
    return { json };
  } catch {
    // Do not surface transport errors or upstream payloads in the admin UI.
    return;
  }
}
