import type {
  ProjectImageStudioState,
  ProjectSeoWorkspace,
} from "@sokosumi/core-client";
import { seoAuditSiteHost } from "@sokosumi/utils";
import { z } from "zod";
import {
  type SeoOwner,
  seoOwnerApiPath,
  seoViewerHeaders,
} from "@/lib/seo/owner";

export type Work =
  | { kind: "seo"; owner: SeoOwner; taskId: string }
  | { kind: "studio"; projectId: string; jobId: string };

export const activityList = z
  .array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("seo"),
        owner: z.object({ kind: z.enum(["audit", "project"]), id: z.uuid() }),
        taskId: z.uuid(),
        started: z.number(),
      }),
      z.object({
        kind: z.literal("studio"),
        projectId: z.uuid(),
        jobId: z.uuid(),
        started: z.number(),
      }),
    ]),
  )
  .max(12);

export type Activity = z.infer<typeof activityList>[number];
/** The site is what tells two audits of one start apart. It is read with the state and never stored. */
export type Update = { site?: string } & (
  | { state: "queued" | "running" | "waiting"; percent?: number }
  | { state: "complete" | "failed" | "remove" }
);

export const expires = (activity: Activity) =>
  Date.now() - activity.started >= 3 * 60 * 60 * 1000;
export const workId = (work: Work) =>
  work.kind === "seo" ? work.taskId : work.jobId;

export function workLink(work: Work) {
  if (work.kind === "studio")
    return "/studio?projectId=" + encodeURIComponent(work.projectId);
  return work.owner.kind === "audit"
    ? "/seo?auditId=" + encodeURIComponent(work.owner.id)
    : "/seo?projectId=" + encodeURIComponent(work.owner.id) + "&view=project";
}

export function shownHere(
  work: Work,
  path: string,
  params: Pick<URLSearchParams, "get">,
) {
  if (work.kind === "studio")
    return path === "/studio" && params.get("projectId") === work.projectId;
  return (
    path === "/seo" &&
    (work.owner.kind === "audit"
      ? params.get("auditId") === work.owner.id
      : !params.get("auditId") &&
        params.get("view") === "project" &&
        params.get("projectId") === work.owner.id)
  );
}

export function seoUpdate(
  data: ProjectSeoWorkspace,
  id: string,
): Update | undefined {
  const update = seoState(data, id);
  const check = data.analyses?.find((row) => row.taskId === id);
  const active = data.activeCheck?.taskId === id ? data.activeCheck : null;
  const pageId =
    check?.primaryPageId ?? check?.pageIds?.[0] ?? active?.pageIds?.[0];
  const page = data.pages?.find((row) => row.id === pageId);
  const site = page && seoAuditSiteHost(page.url);
  return update && site ? { ...update, site } : update;
}

function seoState(data: ProjectSeoWorkspace, id: string): Update | undefined {
  const active = data.activeCheck;
  if (active?.taskId === id) {
    if (active.needsAttention || active.status === "failed")
      return { state: "waiting" };
    if (active.status === "running")
      return { state: "running", percent: active.progress?.percent };
    if (active.status === "requested") return { state: "queued" };
  }
  const check = data.analyses?.find((row) => row.taskId === id);
  switch (check?.status) {
    case "completed":
      return { state: "complete" };
    case "failed":
      return { state: "failed" };
    case "requested":
      return { state: "queued" };
    case "running":
      return { state: "running" };
  }
}

function studioUpdate(
  data: ProjectImageStudioState,
  projectId: string,
  id: string,
): Update | undefined {
  const job = data.jobs?.find(
    (row) => row.id === id && row.projectId === projectId,
  );
  switch (job?.status) {
    case "SUCCEEDED":
      return { state: "complete" };
    case "FAILED":
      return { state: "failed" };
    case "CANCELED":
      return { state: "remove" };
    case "SUBMISSION_UNCERTAIN":
    case "ORPHANED":
      return { state: "waiting" };
    case "RUNNING":
      return { state: "running" };
    case "PENDING":
    case "SUBMITTING":
    case "QUEUED":
      return { state: "queued" };
  }
}

export function statusPath(work: Work) {
  return work.kind === "seo"
    ? seoOwnerApiPath(work.owner)
    : "/api/projects/" +
        encodeURIComponent(work.projectId) +
        "/image-studio/state";
}

// One read per owner even for a Studio batch. Discard prompts, reports and other jobs.
export async function readActivity(
  work: Work,
  userId: string,
  organizationId: string | null,
  signal: AbortSignal,
) {
  const response = await fetch(statusPath(work), {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    headers:
      work.kind === "seo"
        ? seoViewerHeaders(userId, organizationId)
        : undefined,
  });
  if (!response.ok) return undefined;
  const data = await response.json();
  return (id: string) =>
    work.kind === "seo"
      ? seoUpdate(data, id)
      : studioUpdate(data, work.projectId, id);
}
