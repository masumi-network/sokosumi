import { expectConsole } from "@sokosumi/utils/test-console";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { listTasksMock, getReadableTaskMock } = vi.hoisted(() => ({
  listTasksMock: vi.fn(),
  getReadableTaskMock: vi.fn(),
}));

vi.mock("@/middleware/auth-middleware", () => ({
  withSession:
    (handler: (params: unknown) => Promise<unknown>) =>
    async (params: unknown) =>
      await handler(params),
}));

vi.mock("@/lib/services/task.service", () => ({
  taskService: {
    listTasks: listTasksMock,
    getReadableTask: getReadableTaskMock,
  },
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
    visibility: "PUBLIC",
    events: comment
      ? [
          {
            status: "COMPLETED",
            comment,
            createdAt: new Date("2026-12-04T09:00:00Z"),
          },
        ]
      : [],
    ...overrides,
  };
}

function run(scheduleId: string, activeOrganizationId: string | null = null) {
  return loadScheduleResults({
    scheduleId,
    session: { session: { activeOrganizationId } },
  } as never);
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
    getReadableTaskMock.mockImplementation(async (id: string) =>
      doneTask(id, `Result ${id}`),
    );

    const result = await run(SCHEDULE_ID);

    expect(listTasksMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduleId: SCHEDULE_ID,
        status: "COMPLETED",
        cursor: "next",
      }),
    );
    expect(getReadableTaskMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      ok: true,
      value: [
        {
          taskPath: "/tasks/a",
          name: "Run a",
          finishedAt: "2026-12-04T09:00:00.000Z",
          result: "Result a",
        },
        {
          taskPath: "/tasks/b",
          name: "Run b",
          finishedAt: "2026-12-04T09:00:00.000Z",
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
    getReadableTaskMock.mockImplementation(async (id: string) =>
      id === "gone"
        ? null
        : id === "other"
          ? doneTask(id, "x", { scheduleId: "another" })
          : doneTask(id, null),
    );

    expect(await run(SCHEDULE_ID)).toEqual({
      ok: true,
      value: [],
    });
  });

  it("fails as a whole when a read fails for a reason other than access", async () => {
    expectConsole("error", "Failed to load Schedule results");
    listTasksMock.mockResolvedValue({
      tasks: [
        { id: "a", commentsCount: 1 },
        { id: "b", commentsCount: 1 },
      ],
      pagination: null,
    });
    getReadableTaskMock
      .mockResolvedValueOnce(doneTask("a", "Result a"))
      .mockRejectedValueOnce(new Error("Core down"));

    expect(await run(SCHEDULE_ID)).toEqual({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR" },
    });
  });

  it("refuses private runs in an organization, where Files are shared, but not in a personal workspace", async () => {
    listTasksMock.mockResolvedValue({
      tasks: [{ id: "a", commentsCount: 1 }],
      pagination: null,
    });
    getReadableTaskMock.mockResolvedValue(
      doneTask("a", "Secret", { visibility: "PRIVATE" }),
    );

    expect(await run(SCHEDULE_ID, "org-1")).toEqual({
      ok: false,
      error: { code: "UNAUTHORIZED" },
    });
    expect(await run(SCHEDULE_ID, null)).toMatchObject({ ok: true });
  });

  it("refuses an id that is not a uuid", async () => {
    expect(await run("nope")).toEqual({
      ok: false,
      error: { code: "BAD_INPUT" },
    });
    expect(listTasksMock).not.toHaveBeenCalled();
  });

  it("fails as a whole when Core cannot list the Tasks", async () => {
    expectConsole("error", "Failed to load Schedule results");
    listTasksMock.mockRejectedValue(new Error("down"));

    expect(await run(SCHEDULE_ID)).toEqual({
      ok: false,
      error: { code: "INTERNAL_SERVER_ERROR" },
    });
  });
});
