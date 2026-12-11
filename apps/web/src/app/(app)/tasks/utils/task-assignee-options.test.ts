import { beforeEach, describe, expect, it, vi } from "vitest";

const listTaskScheduleAssigneeOptionsMock = vi.fn();
const listTaskAssigneeMemberOptionsMock = vi.fn();
const getWorkspaceCalendarMock = vi.fn();
const getSessionMock = vi.fn();

vi.mock("@/lib/auth/auth.server", () => ({
  getSession: () => getSessionMock(),
}));

vi.mock("next-intl/server", () => ({
  getTimeZone: async () => "Pacific/Auckland",
}));

vi.mock("@/lib/services/task.service", () => ({
  taskService: {
    getWorkspaceCalendar: (...args: unknown[]) =>
      getWorkspaceCalendarMock(...args),
  },
}));

vi.mock("./task-schedule-assignee-options", () => ({
  listTaskScheduleAssigneeOptions: () => listTaskScheduleAssigneeOptionsMock(),
}));

vi.mock("./task-assignee-members", () => ({
  listTaskAssigneeMemberOptions: (...args: unknown[]) =>
    listTaskAssigneeMemberOptionsMock(...args),
}));

import { listTaskAssigneeOptions } from "./task-assignee-options";

const MEMBER_OPTION = {
  id: "user-1",
  slug: "alice@example.com",
  name: "Alice",
  kind: "user" as const,
  image: "",
  vendor: {
    id: "workspace-members",
    name: "Members",
    slug: "workspace-members",
    logos: { light: null, dark: null },
  },
};
const COWORKER = {
  id: "coworker-1",
  slug: "coworker-one",
  name: "Coworker One",
  kind: "coworker" as const,
  image: "",
  vendor: { id: "vendor-1", name: "Vendor", slug: "vendor", logos: {} },
};

describe("listTaskAssigneeOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getWorkspaceCalendarMock.mockResolvedValue({ items: [] });
    getSessionMock.mockResolvedValue({
      session: { activeOrganizationId: "org-1" },
    });
    listTaskAssigneeMemberOptionsMock.mockResolvedValue([MEMBER_OPTION]);
    listTaskScheduleAssigneeOptionsMock.mockResolvedValue([
      { id: "bot-1", kind: "sokoBot", name: "sokoBot" },
      COWORKER,
    ]);
  });

  it("lists the owner Soko Bot first, then members and coworkers of the workspace", async () => {
    const options = await listTaskAssigneeOptions("org-1");

    expect(listTaskAssigneeMemberOptionsMock).toHaveBeenCalledWith("org-1");
    expect(listTaskScheduleAssigneeOptionsMock).toHaveBeenCalledOnce();
    expect(options.map((option) => [option.id, option.kind])).toEqual([
      ["bot-1", "sokoBot"],
      ["user-1", "user"],
      ["coworker-1", "coworker"],
    ]);
    expect(options[0]?.name).toBe("sokoBot");
  });

  it("propagates a prerender interruption when schedule assignees load", async () => {
    const interrupted = Object.assign(new Error("Prerender completed"), {
      digest: "HANGING_PROMISE_REJECTION",
    });
    listTaskScheduleAssigneeOptionsMock.mockRejectedValue(interrupted);

    await expect(listTaskAssigneeOptions("org-1")).rejects.toBe(interrupted);
  });

  it("still lists members when coworkers and the Soko Bot fail to load", async () => {
    listTaskScheduleAssigneeOptionsMock.mockRejectedValue(
      new Error("core down"),
    );

    const options = await listTaskAssigneeOptions("org-1");

    expect(options.map((option) => option.id)).toEqual(["user-1"]);
  });

  it("reuses members already loaded by the Tasks page", async () => {
    const options = await listTaskAssigneeOptions("org-1", {
      members: [MEMBER_OPTION],
    });

    expect(listTaskAssigneeMemberOptionsMock).not.toHaveBeenCalled();
    expect(options.map((option) => option.id)).toEqual([
      "bot-1",
      "user-1",
      "coworker-1",
    ]);
  });

  it("marks members on Company leave today, and lists them when the read fails", async () => {
    getWorkspaceCalendarMock.mockResolvedValueOnce({
      items: [
        {
          kind: "companyLeave",
          userId: "user-1",
          from: "2026-12-08",
          to: "2026-12-12",
        },
      ],
    });
    const options = await listTaskAssigneeOptions("org-1");
    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({ types: "leave" }),
    );
    expect(options.find((option) => option.id === "user-1")?.away).toEqual({
      from: "2026-12-08",
      to: "2026-12-12",
    });

    getWorkspaceCalendarMock.mockRejectedValueOnce(new Error("core down"));
    const fallback = await listTaskAssigneeOptions("org-1");
    expect(fallback.find((option) => option.id === "user-1")?.away).toBe(
      undefined,
    );
  });

  it("reads no leave in a personal workspace", async () => {
    await listTaskAssigneeOptions(null);
    expect(getWorkspaceCalendarMock).not.toHaveBeenCalled();
  });

  it("reads no leave for an organization other than the active one", async () => {
    await listTaskAssigneeOptions("org-2");
    expect(getWorkspaceCalendarMock).not.toHaveBeenCalled();
  });

  it("reads the reader's today", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-09T20:00:00.000Z") });
    try {
      await listTaskAssigneeOptions("org-1");
    } finally {
      vi.useRealTimers();
    }
    // 20:00 UTC on Dec 9 is already Dec 10 in Auckland.
    expect(getWorkspaceCalendarMock).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date("2026-12-10T00:00:00.000Z"),
      }),
    );
  });
});
