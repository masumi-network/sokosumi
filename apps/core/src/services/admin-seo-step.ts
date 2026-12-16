import { getEnv } from "@/config/env";
import { readSeoRecording } from "./admin-seo-alerts";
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
  const { SEO_AUDIT_SNAPSHOT_ENDPOINT: endpoint, SEO_AUDIT_SNAPSHOT_KEY: key } =
    getEnv();
  if (!endpoint || !key) return;
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return;
  url.pathname =
    url.pathname.replace(/\/$/, "") + "/" + run.taskId + "/" + index;
  try {
    const response = await fetch(url, {
      headers: { authorization: "Bearer " + key },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 3_000_000) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
    const json = Buffer.concat(chunks).toString("utf8");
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
