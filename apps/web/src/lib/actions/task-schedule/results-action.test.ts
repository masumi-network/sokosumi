import { expectConsole } from "@sokosumi/utils/test-console";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { listTasksMock, getTaskByIdMock } = vi.hoisted(() => ({
  listTasksMock: vi.fn(),
  getTaskByIdMock: vi.fn(),
}));

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: unknown) =>
      await handler(params),
}));

vi.mock("@/lib/services/task.service", () => ({
  taskService: { listTasks: listTasksMock, getTaskById: getTaskByIdMock },
}));

import { loadScheduleResults } from "./results-action";

const SCHEDULE_ID = "01960001-0001-7001-8001-000000000042";

function doneTask(id: string, comment: string | null, overrides = {}) {
  return {
    id,
    identifier: null,
    name: `Run ${id}`,
    scheduleId: SCHEDULE_ID,
    status: "COMPLETED",
    events: comment
      ? [
          {
            status: "COMPLETED",
            comment,
            createdAt: new Date("2026-12-04T09:00:00Z"),
            actor: { type: "coworker", coworker: { name: "Scout" } },
          },
        ]
      : [],
    ...overrides,
  };
}

describe("loadScheduleResults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads every page of done Tasks and returns each result", async () => {
    listTasksMock
      .mockResolvedValueOnce({
        tasks: [
          { id: "a", commentsCount: 1 },
          { id: "silent", commentsCount: 0 },
        ],
        pagination: { nextCursor: "next" },
      })
      .mockResolvedValueOnce({
        tasks: [{ id: "b", commentsCount: 2 }],
        pagination: { nextCursor: null },
      });
    getTaskByIdMock.mockImplementation(async (id: string) =>
      doneTask(id, `Result ${id}`),
    );

    const result = await loadScheduleResults({ scheduleId: SCHEDULE_ID });

    expect(listTasksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: SCHEDULE_ID,
        status: "COMPLETED",
        cursor: "next",
      }),
    );
    expect(getTaskByIdMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      ok: true,
      value: [
        {
          taskPath: "/tasks/a",
          name: "Run a",
          finishedAt: "2026-12-04T09:00:00.000Z",
          by: "Scout",
          result: "Result a",
        },
        {
          taskPath: "/tasks/b",
          name: "Run b",
          finishedAt: "2026-12-04T09:00:00.000Z",
          by: "Scout",
          result: "Result b",
        },
      ],
    });
  });

  it("leaves out Tasks that are hidden, moved or have no done comment", async () => {
    listTasksMock.mockResolvedValue({
      tasks: ["gone", "other", "empty"].map((id) => ({
        id,
        commentsCount: 1,
      })),
      pagination: null,
    });
    getTaskByIdMock.mockImplementation(async (id: string) =>
      id === "gone"
        ? null
        : id === "other"
          ? doneTask(id, "x", { scheduleId: "another" })
          : doneTask(id, null),
    );

    expect(await loadScheduleResults({ scheduleId: SCHEDULE_ID })).toEqual({
      ok: true,
      value: [],
    });
  });

  it("refuses an id that is not a uuid", async () => {
    expect(await loadScheduleResults({ scheduleId: "nope" })).toEqual({
      ok: false,
      error: { code: "BAD_INPUT" },
    });
    expect(listTasksMock).not.toHaveBeenCalled();
  });

  it("fails as a whole when Core cannot list the Tasks", async () => {
    expectConsole("error", "Failed to load Schedule results");
    listTasksMock.mockRejectedValue(new Error("down"));

    expect(await loadScheduleResults({ scheduleId: SCHEDULE_ID })).toEqual({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR" },
    });
  });
});
