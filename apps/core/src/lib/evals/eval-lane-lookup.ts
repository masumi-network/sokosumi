import prisma from "@/lib/db/prisma";
import { evalWorldWorkspace } from "@/lib/evals/eval-world-context";

/**
 * Fail-closed: whether this work is an eval lane's. True inside a lane
 * turn's eval-world mark, or for a Project that is a lane's Cuso, read from
 * the table now (no per-process cache), so background work a turn started
 * and work on a lane registered a moment ago both count.
 */
export async function isEvalProjectNow(projectId: string): Promise<boolean> {
  if (evalWorldWorkspace()) return true;
  if (typeof prisma.evalLane?.findFirst !== "function") return false;
  const lane = await prisma.evalLane.findFirst({
    where: { cusoProjectId: projectId },
    select: { lane: true },
  });
  if (lane) return true;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { workspaceId: true },
  });
  if (!project) return false;
  return Boolean(
    await prisma.evalLane.findUnique({
      where: { workspaceId: project.workspaceId },
      select: { lane: true },
    }),
  );
}
