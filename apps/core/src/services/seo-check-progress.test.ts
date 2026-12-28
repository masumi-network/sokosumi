import { TaskStatus } from "@sokosumi/database";
import { afterEach, expect, it, vi } from "vitest";
import * as env from "@/config/env";
import { visibleSeoCheck } from "./seo-check-progress";

const slot = {
  id: "analysis",
  taskId: "visible",
  kind: "audit_full",
  status: "requested",
  pageIds: [],
  createdAt: new Date(),
};
const task = { id: slot.taskId, status: TaskStatus.RUNNING, archivedAt: null };
afterEach(() => vi.restoreAllMocks());

it("fetches only the visible running task and forwards only matching public progress", async () => {
  const config = env.getEnv();
  vi.spyOn(env, "getEnv").mockReturnValue({
    ...config,
    SEO_AUDIT_SNAPSHOT_ENDPOINT: "https://worker.test/audit-snapshots",
    SEO_AUDIT_SNAPSHOT_KEY: "x".repeat(40),
  });
  const fetcher = vi.spyOn(globalThis, "fetch");
  await visibleSeoCheck([slot], []);
  await visibleSeoCheck(
    [slot],
    [{ ...task, status: TaskStatus.INPUT_REQUIRED }],
  );
  await visibleSeoCheck([slot], [{ ...task, status: TaskStatus.COMPLETED }]);
  expect(fetcher).not.toHaveBeenCalled();
  const progress = {
    stage: "search",
    percent: 41,
    estimatedFinishAt: new Date().toISOString(),
  };
  fetcher.mockResolvedValueOnce(
    Response.json({ ...progress, taskId: slot.taskId }),
  );
  expect((await visibleSeoCheck([slot], [task]))?.progress).toEqual(progress);
  expect(String(fetcher.mock.calls[0][0])).toBe(
    "https://worker.test/audit-snapshots/visible/progress",
  );
  for (const invalid of [
    { taskId: "another" },
    { taskId: slot.taskId, percent: 100 },
    { taskId: slot.taskId, stage: "private" },
    { taskId: slot.taskId, raw: "private" },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...progress, ...invalid }));
    expect((await visibleSeoCheck([slot], [task]))?.progress).toBeNull();
  }
  fetcher.mockRejectedValueOnce(new Error("worker unavailable"));
  expect(await visibleSeoCheck([slot], [task])).toMatchObject({
    status: "running",
    progress: null,
  });
});

it("a late worker response supplies the next poll without delaying the workspace or leaking a hidden task", async () => {
  vi.spyOn(env, "getEnv").mockReturnValue({
    ...env.getEnv(),
    SEO_AUDIT_SNAPSHOT_ENDPOINT: "https://worker.test/audit-snapshots",
    SEO_AUDIT_SNAPSHOT_KEY: "x".repeat(40),
  });
  const slow = { ...slot, taskId: "slow" };
  const visible = [{ ...task, id: slow.taskId }];
  const response = Promise.withResolvers<Response>();
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockReturnValueOnce(response.promise)
    .mockImplementation(
      () =>
        new Promise<Response>((resolve) =>
          setTimeout(() => resolve(new Response(null, { status: 503 })), 500),
        ),
    );
  const progress = {
    stage: "review",
    percent: 56,
    estimatedFinishAt: new Date().toISOString(),
  };
  vi.useFakeTimers();
  try {
    const first = visibleSeoCheck([slow], visible);
    const second = visibleSeoCheck([slow], visible);
    await vi.advanceTimersByTimeAsync(221);
    expect((await first)?.progress).toBeNull();
    expect((await second)?.progress).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    response.resolve(Response.json({ ...progress, taskId: slow.taskId }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await visibleSeoCheck([slow], []))?.progress).toBeUndefined();
    const next = visibleSeoCheck([slow], visible);
    await vi.advanceTimersByTimeAsync(221);
    expect((await next)?.progress).toEqual(progress);
    await vi.advanceTimersByTimeAsync(60_000);
    const expired = visibleSeoCheck([slow], visible);
    await vi.advanceTimersByTimeAsync(221);
    expect((await expired)?.progress).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
  } finally {
    vi.useRealTimers();
  }
});
