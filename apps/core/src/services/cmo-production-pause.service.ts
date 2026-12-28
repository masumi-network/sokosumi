import prisma from "@/lib/db/prisma";
import type { Cuso } from "@/services/cmo-cuso.service";
import {
  cmoProductionLockKey,
  kickCmoProduction,
} from "@/services/cmo-production.service";

export interface CmoProductionPause {
  paused: boolean;
  pausedAt: string | null;
}

/** Whether the owner has paused this Project's month. */
export async function readCmoProductionPause(
  projectId: string,
): Promise<CmoProductionPause> {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { cmoProductionPausedAt: true },
  });
  const pausedAt = project.cmoProductionPausedAt;
  return {
    paused: pausedAt !== null,
    pausedAt: pausedAt?.toISOString() ?? null,
  };
}

/**
 * Pauses the month: Core starts no production run, picture or calendar write
 * for the Project until it is resumed, and the runs making pieces now stop.
 * Under the run-start lock, so a run either sees the pause or is stopped by it.
 */
export async function pauseCmoProduction(
  cuso: Pick<Cuso, "sokoBotId" | "projectId">,
): Promise<
  CmoProductionPause & {
    alreadyPaused: boolean;
    stoppedRuns: number;
    stoppedMedia: number;
  }
> {
  const { pausedAt, alreadyPaused } = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${cmoProductionLockKey(cuso.sokoBotId)}::TEXT, 0))`;
      const { cmoProductionPausedAt } = await tx.project.findUniqueOrThrow({
        where: { id: cuso.projectId },
        select: { cmoProductionPausedAt: true },
      });
      if (cmoProductionPausedAt)
        return { pausedAt: cmoProductionPausedAt, alreadyPaused: true };
      const updated = await tx.project.update({
        where: { id: cuso.projectId },
        data: { cmoProductionPausedAt: new Date() },
        select: { cmoProductionPausedAt: true },
      });
      return {
        pausedAt: updated.cmoProductionPausedAt ?? new Date(),
        alreadyPaused: false,
      };
    },
    // A run start holds the lock while it starts, up to its own 60 s.
    { maxWait: 10_000, timeout: 70_000 },
  );
  const { sokoBotControlPlane } = await import(
    "@/services/soko-bot-control-plane.service"
  );
  const { cancelCmoMonthJobs } = await import(
    "@/services/image-studio-jobs.service"
  );
  const [stoppedRuns, stoppedMedia] = await Promise.all([
    sokoBotControlPlane.cancelCmoProductionTurns(cuso.sokoBotId),
    cancelCmoMonthJobs(cuso.projectId),
  ]);
  return {
    paused: true,
    pausedAt: pausedAt.toISOString(),
    alreadyPaused,
    stoppedRuns,
    stoppedMedia,
  };
}

/** Resumes the month and moves it on now; the sync takes over if a chat holds it. */
export async function resumeCmoProduction(
  cuso: Pick<Cuso, "sokoBotId" | "projectId">,
): Promise<CmoProductionPause & { wasPaused: boolean }> {
  const { count } = await prisma.project.updateMany({
    where: { id: cuso.projectId, cmoProductionPausedAt: { not: null } },
    data: { cmoProductionPausedAt: null },
  });
  if (count > 0) await kickCmoProduction(cuso.sokoBotId);
  return { paused: false, pausedAt: null, wasPaused: count > 0 };
}
