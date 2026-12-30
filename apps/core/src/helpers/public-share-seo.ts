import { hasSeoTaskRequest, SEO_PRIVATE_MARKERS } from "@sokosumi/utils";

import prisma from "@/lib/db/prisma";

/**
 * A public Share token is a bearer link. A SEO Task approved with Search
 * Console holds the owner's property data in its report files, so a token
 * reader must get neither those files nor the Job links that lead to them.
 *
 * The approved analysis is the authority: `request.searchConsoleAccess` is
 * frozen on it at approval, `null` meaning an explicit limited audit and
 * absent meaning no Search Console. It is read by `taskId`, so a Project-owned
 * and an Audit-owned analysis answer the same way, and no owner lookup can
 * miss a Task. Any other value, even one that does not parse, hides.
 * `request.analyticsAccess` (the GA4 grant) hides the same way when present.
 *
 * A Task with no analysis row (its owner was deleted, which cascades) cannot
 * prove it had no Search Console data. It hides when its description still
 * holds a full-audit or crawl-continuation request line.
 */
export async function taskHoldsSearchConsoleData(task: {
  id: string;
  description: string | null;
}): Promise<boolean> {
  const analysis = await prisma.projectSeoAnalysis.findUnique({
    where: { taskId: task.id },
    select: { request: true },
  });
  if (!analysis)
    return SEO_PRIVATE_MARKERS.some((marker) =>
      hasSeoTaskRequest(task.description, marker),
    );
  const request = analysis.request;
  if (typeof request !== "object" || request === null || Array.isArray(request))
    return true;
  // A GA4 or web analytics grant is private owner data too.
  return (
    (request.searchConsoleAccess ?? null) !== null ||
    (request.analyticsAccess ?? null) !== null ||
    (request.trafficAccess ?? null) !== null
  );
}
