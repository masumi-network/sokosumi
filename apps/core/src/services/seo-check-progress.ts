import { waitUntil } from "@vercel/functions";
import { z } from "zod";
import { runAsBackgroundWork } from "@/lib/evlog";
import { seoCheckProgressSchema } from "@/schemas/project-seo-history.schema";
import { workerRecord } from "./admin-seo-worker-record";
import { seoActiveCheck } from "./project-seo-analysis-concurrency";

const checkpoint = seoCheckProgressSchema.extend({ taskId: z.string() });

type Progress = z.infer<typeof seoCheckProgressSchema>;
const pending = new Map<string, Promise<Progress | null>>();
const recent = new Map<string, { progress: Progress; expires: number }>();

async function readProgress(id: string) {
  try {
    const raw = await workerRecord(id, "progress");
    if (!raw) return null;
    const { taskId, ...progress } = checkpoint.parse(JSON.parse(raw));
    if (taskId !== id) return null;
    const previous = recent.get(id);
    if (
      previous &&
      previous.expires > Date.now() &&
      previous.progress.percent > progress.percent
    )
      return previous.progress;
    recent.delete(id);
    if (recent.size >= 256) recent.delete(recent.keys().next().value!);
    recent.set(id, { progress, expires: Date.now() + 60_000 });
    return progress;
  } catch {
    return null;
  }
}

// The workspace already verified visibility. Never resolve a hidden task from an analysis ID.
// Start this in parallel with the remaining workspace reads. A missed poll is non-fatal.
export async function visibleSeoCheck(
  ...args: Parameters<typeof seoActiveCheck>
) {
  const check = seoActiveCheck(...args);
  if (!check?.taskId || check.status !== "running" || check.needsAttention)
    return check;
  const id = check.taskId;
  // A slow worker can finish after the workspace response and supply the
  // next poll. Only keep validated timing data, keyed by the visible task.
  let read = pending.get(id);
  if (!read) {
    read = runAsBackgroundWork(() => readProgress(id)).finally(() =>
      pending.delete(id),
    );
    pending.set(id, read);
    waitUntil(read);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const progress = await Promise.race([
      read,
      new Promise<Progress | null>((resolve) => {
        timer = setTimeout(() => {
          const last = recent.get(id);
          resolve(last && last.expires > Date.now() ? last.progress : null);
        }, 220);
      }),
    ]);
    return { ...check, progress };
  } finally {
    clearTimeout(timer);
  }
}
