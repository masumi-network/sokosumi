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
const task: Task = {
  id: "task-1",
  createdAt: at,
  updatedAt: at,
  workspaceId: "ws-1",
  ownerId: "u1",
  owner: { id: "u1", name: "Ada", image: null },
  userId: "u1",
  user: { id: "u1", name: "Ada", image: null },
  organizationId: null,
  organization: null,
  projectId: "p1",
  project: { id: "p1", name: "Launch", identifier: "SOK", logo: null },
  assigneeId: null,
  assigneeSokoBotId: null,
  assigneeUserId: "u2",
  assignee: {
    type: "user",
    id: "u2",
    user: { id: "u2", name: "Bo", image: null },
  },
  participants: [],
  coworkerId: null,
  coworker: null,
  creator: {
    type: "user",
    id: "u1",
    user: { id: "u1", name: "Ada", image: null },
  },
  sokoBotId: null,
  sokoBot: null,
  name: "Fix **login**",
  description: "Secret brief",
  status: TaskStatus.RUNNING,
  number: 12,
  identifier: "SOK-12",
  priority: TaskPriority.HIGH,
  visibility: TaskVisibility.PUBLIC,
  runAt: null,
  dueOn: "2026-12-01",
  parentTaskId: null,
  position: null,
  subtaskProgress: { completed: 1, total: 2 },
  scheduleId: null,
  archivedAt: null,
  grantResumeStatus: null,
  pendingVendorGrantId: null,
  credits: 0,
  events: [],
  jobs: [],
  workspace: { id: "ws-1", organizationId: null, organization: null },
  share: null,
  links: [],
  files: [],
  selectableStatuses: [],
};

function card(ref = "SOK-12", query = "") {
  return GET(new Request(`https://web.test/api/tasks/${ref}/card${query}`), {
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

  it("answers null when the session moved to another workspace", async () => {
    mocks.session.mockResolvedValue({
      status: "authenticated",
      session: {
        user: { id: "u1" },
        session: { activeOrganizationId: "org-b" },
      },
    });
    expect(await (await card("SOK-12", "?workspace=org-a")).json()).toBeNull();
    expect(mocks.getTask).not.toHaveBeenCalled();
    expect(
      await (await card("SOK-12", "?workspace=org-b")).json(),
    ).toMatchObject({ id: "task-1" });
  });

  it("reads a Personal workspace card as an empty workspace", async () => {
    expect(await (await card("SOK-12", "?workspace=")).json()).toMatchObject({
      id: "task-1",
    });
  });

  it("requires a session", async () => {
    mocks.session.mockResolvedValue({ status: "signedOut" });
    expect((await card()).status).toBe(401);
    expect(mocks.getTask).not.toHaveBeenCalled();
  });
});
