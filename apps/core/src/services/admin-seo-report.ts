import {
  isOwnedTaskFileUrl,
  isVercelBlobPublicHost,
  seoReportFileFormat,
} from "@sokosumi/utils";
import { forbidden } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { tryUseLogger } from "@/lib/evlog";
import { isPersonSession, requireAdminAuthContext } from "@/middleware/auth";
import { readSeoRun } from "./admin-seo-alerts";

export function seoAdmin(auth: Parameters<typeof requireAdminAuthContext>[0]) {
  const admin = requireAdminAuthContext(auth);
  if (!isPersonSession(admin))
    throw forbidden("Sign in as an admin to view audit files");
  return admin;
}

export function auditSeoRead(
  adminId: string,
  runId: string,
  format: string,
  index?: number,
) {
  tryUseLogger()?.audit({
    action: "seo.audit." + format,
    actor: { type: "user", id: adminId },
    target: { type: "seo_analysis", id: runId },
    ...(index !== undefined && { reason: "step " + index }),
    outcome: "success",
  });
}

// Never accept a file URL, file ID, workspace or Task ID from the caller.
export async function openSeoReport(
  runId: string,
  format: "pdf" | "markdown" | "json",
) {
  const run = await readSeoRun(runId);
  if (
    !run?.artifactAccess ||
    !run.workspaceId ||
    !run.taskId ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(run.taskId)
  )
    return;
  const task = await prisma.task.findFirst({
    where: {
      id: run.taskId,
      workspaceId: run.workspaceId,
      visibility: "PUBLIC",
      status: "COMPLETED",
    },
    select: {
      assigneeId: true,
      files: {
        where: {
          status: "READY",
          uploadedByCoworkerId: { not: null },
          name: { startsWith: "seo-report-" + run.taskId + "." },
        },
        select: {
          name: true,
          mimeType: true,
          size: true,
          fileUrl: true,
          uploadedByCoworkerId: true,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      },
    },
  });
  if (!task?.assigneeId) return;
  const file = task.files.find(
    (f) =>
      f.uploadedByCoworkerId === task.assigneeId &&
      seoReportFileFormat(run.taskId!, f.name, f.mimeType) === format,
  );
  if (
    !file?.fileUrl ||
    !file.mimeType ||
    !file.size ||
    file.size < 1n ||
    !isOwnedTaskFileUrl(file.fileUrl, run.taskId)
  )
    return;
  const url = new URL(file.fileUrl);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !isVercelBlobPublicHost(url.hostname)
  )
    return;
  try {
    const upstream = await fetch(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(90000),
    });
    const length = upstream.headers.get("content-length");
    if (
      upstream.status !== 200 ||
      !upstream.body ||
      (length &&
        !upstream.headers.has("content-encoding") &&
        length !== String(file.size))
    ) {
      await upstream.body?.cancel();
      return;
    }
    const size = file.size;
    let bytes = 0n;
    const stream = upstream.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += BigInt(chunk.byteLength);
          if (bytes > size) throw new Error("Invalid report length");
          controller.enqueue(chunk);
        },
        flush() {
          if (bytes !== size) throw new Error("Incomplete report");
        },
      }),
    );
    return { stream, name: file.name, type: file.mimeType, size };
  } catch {
    return;
  }
}
