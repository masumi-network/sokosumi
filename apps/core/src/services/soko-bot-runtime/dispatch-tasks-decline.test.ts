import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { askJevMock, resolveVersionMock } = vi.hoisted(() => ({
  askJevMock: vi.fn(),
  resolveVersionMock: vi.fn(),
}));
vi.mock("@/lib/soko-bot/jev", async (original) => ({
  ...(await original<typeof import("@/lib/soko-bot/jev")>()),
  askJev: askJevMock,
}));
vi.mock("@/services/soko-bot-version.service", async (original) => ({
  ...(await original<typeof import("@/services/soko-bot-version.service")>()),
  resolveSokoBotVersion: resolveVersionMock,
}));

import {
  type CoworkerFailureTask,
  checkReplyToTaskChaseRefusal,
} from "./dispatch-tasks";

const COWORKER = "coworker-one";
const BASE_VERSION = getSokoBotVersion("v40");
const DECLINE_VERSION = { ...BASE_VERSION, declineOptions: true as const };

function failedTask(
  events: {
    status: string;
    coworkerId?: string;
    userId?: string;
    comment?: string;
  }[],
  assignee: {
    assigneeCoworkerId?: string | null;
  } = { assigneeCoworkerId: COWORKER },
): CoworkerFailureTask {
  return {
    status: "FAILED",
    assigneeCoworkerId: assignee.assigneeCoworkerId ?? null,
    events: events.map((event) => ({
      status: event.status,
      comment: event.comment ?? null,
      author: {
        coworkerId: event.coworkerId ?? null,
      },
    })),
  };
}

async function checkReply(
  task: CoworkerFailureTask | null,
  options: {
    declineOptions?: boolean;
    comment?: string;
    shared?: boolean;
  } = {},
) {
  resolveVersionMock.mockResolvedValue(
    options.declineOptions === false ? BASE_VERSION : DECLINE_VERSION,
  );
  const readTask = vi.fn(async () => task);
  const refusal = await checkReplyToTaskChaseRefusal(readTask, {
    turn: {
      versionId: "v40",
      source: "EVENT",
      chainDepth: 0,
    },
    taskId: "task-one",
    comment: options.comment ?? "Please take this up again.",
    shared: options.shared ?? false,
  });
  return { refusal, readTask };
}

describe("reply_to_task on a failed Task (E13 declineOptions)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
  });

  it("names the owner's options when the Task's own Coworker set it FAILED", async () => {
    const { refusal, readTask } = await checkReply(
      failedTask([
        { status: "READY", userId: "owner-one" },
        {
          status: "FAILED",
          coworkerId: COWORKER,
          comment: "At capacity until Monday.",
        },
      ]),
    );
    expect(refusal).toMatch(
      /Coworker set it FAILED, saying: "At capacity until Monday\."/,
    );
    expect(refusal).toMatch(/another Coworker \(find_coworkers\)/);
    expect(refusal).toMatch(/create_schedule with runAt/);
    expect(readTask).toHaveBeenCalledWith("task-one");
  });

  it("reports a Coworker's processing failure with its reason, not as a refusal", async () => {
    const { refusal } = await checkReply(
      failedTask([
        {
          status: "FAILED",
          coworkerId: COWORKER,
          comment: "The input format was invalid.",
        },
      ]),
    );
    expect(refusal).toMatch(/saying: "The input format was invalid\."/);
    expect(refusal).toMatch(/information you hold would fix/);
    expect(refusal).not.toMatch(/turned down/);
  });

  it("holds a chase on the owner's failed Task without inventing a Coworker refusal", async () => {
    const { refusal } = await checkReply(
      failedTask([{ status: "FAILED", userId: "owner-one" }], {
        assigneeCoworkerId: null,
      }),
    );
    expect(refusal).toMatch(/Not posted/);
    expect(refusal).toMatch(/status update/);
    expect(refusal).not.toMatch(/Coworker set it FAILED/);
  });

  it("is not a decline when someone other than the assigned Coworker failed it", async () => {
    const { refusal } = await checkReply(
      failedTask([{ status: "FAILED", userId: "owner-one" }]),
    );
    expect(refusal).toMatch(/status update/);
  });

  it("is not a decline when Core's Task read cannot see the Task", async () => {
    const { refusal } = await checkReply(null);
    expect(refusal).toMatch(/status update/);
  });

  it("never reads the Task for a version without declineOptions", async () => {
    const { refusal, readTask } = await checkReply(
      failedTask([{ status: "FAILED", coworkerId: COWORKER }]),
      { declineOptions: false },
    );
    expect(refusal).toMatch(/status update/);
    expect(readTask).not.toHaveBeenCalled();
  });

  it("quotes the failed Task reason with read-only-safe deferred scheduling on declineOptionsV2", async () => {
    resolveVersionMock.mockResolvedValue({
      ...BASE_VERSION,
      declineOptionsV2: true as const,
    });
    const readTask = vi.fn(async () =>
      failedTask([
        {
          status: "FAILED",
          coworkerId: COWORKER,
          comment: "At capacity until Monday.",
        },
      ]),
    );
    const refusal = await checkReplyToTaskChaseRefusal(readTask, {
      turn: {
        versionId: "v42",
        source: "EVENT",
        chainDepth: 0,
      },
      taskId: "task-one",
      comment: "Please take this up again.",
      shared: false,
    });
    expect(refusal).toMatch(/saying: "At capacity until Monday\."/);
    expect(refusal).toMatch(
      /wait for their choice before calling create_schedule/,
    );
    expect(refusal).toMatch(/read-only capabilities/);
  });

  it("never reads the Task when the comment is not held back as a chase", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.1]]));
    const { refusal, readTask } = await checkReply(
      failedTask([
        {
          status: "FAILED",
          coworkerId: COWORKER,
          comment: "Missing workspace URL.",
        },
      ]),
      { comment: "Here is the workspace URL you asked for." },
    );
    expect(refusal).toBeNull();
    expect(readTask).not.toHaveBeenCalled();
  });
});
