import type { Task } from "@sokosumi/core-client";
import {
  TaskPriority,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/core-client";
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";

const mocks = vi.hoisted(() => ({ session: vi.fn(), getTask: vi.fn() }));
vi.mock("@/lib/auth/route-session", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth/route-session")>(
    "@/lib/auth/route-session",
  )),
  readRouteSession: mocks.session,
}));
vi.mock("@/lib/services/task.service", () => ({
  taskService: { getTaskById: mocks.getTask },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () =>
    createTranslator({ locale: "en", messages: en, namespace: "App.Tasks" }),
}));

import { GET } from "./route";

const at = new Date("2026-11-20T10:00:00.000Z");
const task = {
  id: "task-1",
  identifier: "SOK-12",
  name: "Fix **login**",
  description: "Secret brief",
  status: TaskStatus.RUNNING,
  priority: TaskPriority.HIGH,
  visibility: TaskVisibility.PUBLIC,
  project: { id: "p1", name: "Launch" },
  createdAt: at,
  updatedAt: at,
  statusSince: at,
  runAt: null,
  dueOn: "2026-12-01",
  ownerId: "u1",
  owner: { id: "u1", name: "Ada", image: null },
  assignee: {
    type: "user",
    id: "u2",
    user: { id: "u2", name: "Bo", image: null },
  },
  assigneeId: null,
  assigneeUserId: "u2",
  participants: [],
  subtaskProgress: { completed: 1, total: 2 },
  commentsCount: 3,
  jobsCount: 0,
  tags: [],
  workspaceTags: [],
} as unknown as Task;

function card(ref = "SOK-12") {
  return GET(new Request(`https://web.test/api/tasks/${ref}/card`), {
    params: Promise.resolve({ taskId: ref }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({
    status: "authenticated",
    session: { user: { id: "u1" } },
  });
  mocks.getTask.mockResolvedValue(task);
});

describe("Task link card read", () => {
  it("reads the Task as the signed-in reader and returns only card fields", async () => {
    const response = await card();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getTask).toHaveBeenCalledWith("SOK-12");
    const body = await response.json();
    expect(body).toMatchObject({
      id: "task-1",
      identifier: "SOK-12",
      name: "Fix login",
      status: TaskStatus.RUNNING,
      dueOn: "2026-12-01",
      assignee: { id: "u2", name: "Bo", kind: "user" },
      createdAt: at.toISOString(),
    });
    expect(JSON.stringify(body)).not.toContain("Secret brief");
  });

  it("answers null, not an error, when the reader cannot open the Task", async () => {
    mocks.getTask.mockResolvedValue(null);
    const response = await card("SOK-99");
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  });

  it("requires a session", async () => {
    mocks.session.mockResolvedValue({ status: "signedOut" });
    expect((await card()).status).toBe(401);
    expect(mocks.getTask).not.toHaveBeenCalled();
  });
});
