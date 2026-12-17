import { readSeoRecording } from "./admin-seo-alerts";
import { workerRecord } from "./admin-seo-worker-record";
import { requireSeoOwner } from "./project-seo-store";

/** Only pass a server-resolved Task and the ordinal in its immutable timeline to the worker. */
export async function readAdminSeoStep(
  id: string,
  index: number,
  userId: string,
) {
  const run = await readSeoRecording(id);
  const step = run?.timeline.spans[index];
  if (
    !run?.workspaceId ||
    !run.taskId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(run.taskId) ||
    !step?.snapshot
  )
    return;
  const owner = run.auditId
    ? { kind: "audit" as const, id: run.auditId }
    : run.projectId
      ? { kind: "project" as const, id: run.projectId }
      : null;
  if (!owner) return;
  // Being an admin doesn't grant access to the report's Search Console or Analytics evidence.
  await requireSeoOwner({
    userId,
    workspaceId: run.workspaceId,
    organizationId: run.organizationId,
    owner,
  });
  try {
    const json = await workerRecord(run.taskId, index);
    if (!json) return;
    const data = JSON.parse(json);
    if (
      data?.schema !== "seo-audit-step/1" ||
      data.index !== index ||
      data.span?.snapshot !== step.snapshot ||
      data.span.step !== step.step ||
      data.span.page !== step.page ||
      data.span.startMs !== step.startMs ||
      data.span.endMs !== step.endMs
    )
      return;
    if (Buffer.byteLength(JSON.stringify({ json })) > 4_000_000) return;
    return { json };
  } catch {
    // Do not surface transport errors or upstream payloads in the admin UI.
    return;
  }
}
