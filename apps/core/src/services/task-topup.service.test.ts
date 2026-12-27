import { TaskStatus } from "@sokosumi/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { markOutOfCreditsTasksAsToppedUp } from "./task-topup.service";

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

vi.mock("@/helpers/notification-email-dispatch", () => ({
  cancelNotificationEmails: vi.fn().mockResolvedValue(undefined),
  EMAILED_NOTIFICATION_COLUMNS: { id: true },
}));

const tasksPausedByDailyLimit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/soko-bot/daily-credit-cap", () => ({ tasksPausedByDailyLimit }));

function createTx() {
  return {
    task: {
      findMany: vi.fn().mockResolvedValue([{ id: "tsk_1" }]),
      update: vi.fn().mockResolvedValue({ id: "tsk_1" }),
    },
    notification: {
      updateManyAndReturn: vi.fn().mockResolvedValue([]),
    },
  };
}

describe("markOutOfCreditsTasksAsToppedUp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tasksPausedByDailyLimit.mockResolvedValue(new Set());
  });

  it("resumes the personal Tasks the topped-up person owns", async () => {
    const tx = createTx();

    await markOutOfCreditsTasksAsToppedUp({
      organizationId: null,
      userId: "user_1",
      tx: tx as never,
    });

    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          ownerId: "user_1",
          status: TaskStatus.OUT_OF_CREDITS,
        },
      }),
    );
    expect(tx.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_1", status: TaskStatus.OUT_OF_CREDITS },
        data: expect.objectContaining({
          status: TaskStatus.CREDITS_TOPPED_UP,
        }),
      }),
    );
  });

  it("resumes every out-of-credits Task of an Organization, with or without an Owner", async () => {
    const tx = createTx();

    await markOutOfCreditsTasksAsToppedUp({
      organizationId: "org_1",
      userId: null,
      tx: tx as never,
    });

    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: "org_1", status: TaskStatus.OUT_OF_CREDITS },
      }),
    );
    expect(tx.task.update).toHaveBeenCalledTimes(1);
  });

  it("resumes only a Project's Tasks when the credits are that Project's", async () => {
    const tx = createTx();

    await markOutOfCreditsTasksAsToppedUp({
      organizationId: "org_1",
      projectId: "project_1",
      userId: null,
      tx: tx as never,
    });

    expect(tx.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: "org_1",
          projectId: "project_1",
          status: TaskStatus.OUT_OF_CREDITS,
        },
      }),
    );
  });

  it("leaves a Task paused that a Soko Bot's daily limit paused", async () => {
    const tx = createTx();
    tx.task.findMany.mockResolvedValue([{ id: "tsk_1" }, { id: "tsk_2" }]);
    tasksPausedByDailyLimit.mockResolvedValue(new Set(["tsk_1"]));

    await markOutOfCreditsTasksAsToppedUp({
      organizationId: null,
      userId: "user_1",
      tx: tx as never,
    });

    expect(tasksPausedByDailyLimit).toHaveBeenCalledWith(tx, [
      "tsk_1",
      "tsk_2",
    ]);
    expect(tx.task.update).toHaveBeenCalledTimes(1);
    expect(tx.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "tsk_2", status: TaskStatus.OUT_OF_CREDITS },
      }),
    );
  });
});
