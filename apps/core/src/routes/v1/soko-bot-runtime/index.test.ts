import { SOKO_BOT_TURN_TOKEN_HEADER } from "@sokosumi/soko-bot";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { describe, expect, it, vi } from "vitest";
import { conflict, tooManyRequests } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { issueTurnToken } from "@/lib/soko-bot/sandbox/turn-token";
import { SokoBotToolTimeoutError } from "@/lib/soko-bot/turn-loop";
import { SokoBotImageRefusedError } from "@/services/soko-bot-runtime.service";
import { coreLogEvents } from "@/test/core-log";

const service = vi.hoisted(() => ({
  completeSandboxTurn: vi.fn(),
  failSandboxTurn: vi.fn(),
  grantSandboxUpload: vi.fn(),
  proxySandboxModelCall: vi.fn(),
  recordSandboxAction: vi.fn(),
  recordSandboxActionResult: vi.fn(),
  recordSandboxReasoning: vi.fn(),
  recordSandboxStall: vi.fn(),
  runSandboxTool: vi.fn(),
  sandboxFileSource: vi.fn(),
  startSandboxTurn: vi.fn(),
}));
// PostgreSQL's clock is the test clock here, unless a test takes it down.
const databaseNow = vi.hoisted(() => vi.fn(async () => new Date()));
vi.mock("@/lib/db/database-now", () => ({ databaseNow }));
vi.mock("@/services/soko-bot-sandbox-turn.service", () => service);

const { default: runtimeRouter } = await import("./index");

const app = new Hono()
  .use(requestId())
  .use(coreEvlogMiddleware())
  .route("/v1/soko-bot-runtime", runtimeRouter)
  .onError(errorHandler);

const TURN_ID = "0196a001-0001-7001-8001-000000000001";
const OTHER_TURN_ID = "0196a001-0001-7001-8001-000000000002";
const SESSION_ID = "0196a001-0001-7001-8001-0000000000a1";

function token(turnId = TURN_ID) {
  return issueTurnToken({
    turnId,
    sessionId: SESSION_ID,
    expiresAt: Date.now() + 60_000,
  });
}

function post(
  route: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return app.request(`/v1/soko-bot-runtime/turns/${TURN_ID}${route}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [SOKO_BOT_TURN_TOKEN_HEADER]: token(),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

const startFailed = {
  event: "start_failed",
  coreResponse: {
    status: 409,
    kind: CORE_API_ERROR_KINDS.SOKO_BOT_TURN_INACTIVE,
  },
  errorName: "Error",
};
const exited = {
  code: "runner_exited",
  message: "The runner ended with exit code 1",
};

describe("POST /turns/:turnId/fail with the runner's diagnostic", () => {
  it("hands Core's failure path the diagnostic", async () => {
    const response = await post("/fail", {
      ...exited,
      diagnostic: startFailed,
    });

    expect(response.status).toBe(200);
    expect(service.failSandboxTurn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ turnId: TURN_ID, sessionId: SESSION_ID }),
      exited,
      startFailed,
    );
  });

  it("rejects another turn's token before anything runs", async () => {
    const response = await post(
      "/fail",
      { ...exited, diagnostic: startFailed },
      { [SOKO_BOT_TURN_TOKEN_HEADER]: token(OTHER_TURN_ID) },
    );

    expect(response.status).toBe(401);
    expect(service.failSandboxTurn).not.toHaveBeenCalled();
  });

  it("rejects a bad token without the database, even while it is down", async () => {
    databaseNow.mockClear();
    databaseNow.mockRejectedValueOnce(new Error("Database unavailable"));
    try {
      const response = await post(
        "/fail",
        { ...exited, diagnostic: startFailed },
        { [SOKO_BOT_TURN_TOKEN_HEADER]: token(OTHER_TURN_ID) },
      );

      expect(response.status).toBe(401);
      expect(databaseNow).not.toHaveBeenCalled();
    } finally {
      databaseNow.mockReset();
      databaseNow.mockImplementation(async () => new Date());
    }
  });

  it.each([
    ["an unknown event", { event: "anything" }],
    ["text of its own", { ...startFailed, why: "USER-WRITTEN" }],
    ["a field outside the schema", { ...startFailed, note: "USER-WRITTEN" }],
    [
      "text in coreResponse",
      { ...startFailed, coreResponse: { status: 409, kind: "USER-WRITTEN" } },
    ],
    [
      "an extra coreResponse field",
      {
        ...startFailed,
        coreResponse: { status: 409, message: "USER-WRITTEN" },
      },
    ],
    ["an unknown error name", { ...startFailed, errorName: "USER-WRITTEN" }],
    ["a status out of range", { ...startFailed, coreResponse: { status: 42 } }],
  ])(
    "drops a diagnostic with %s but still fails the turn",
    async (_name, diagnostic) => {
      const response = await post("/fail", { ...exited, diagnostic });

      expect(response.status).toBe(200);
      expect(service.failSandboxTurn).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        exited,
        undefined,
      );
      expect(JSON.stringify(coreLogEvents())).not.toContain("USER-WRITTEN");
    },
  );
});

describe("a runtime request's wide event", () => {
  it("carries the verified turn id, so the start call joins the runner's event", async () => {
    service.startSandboxTurn.mockResolvedValue({});

    await post("/start", {});

    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({ turnId: TURN_ID }),
    );
  });
});

describe("POST /turns/:turnId/reasoning", () => {
  it("hands Core a step's reasoning summary while the turn runs", async () => {
    const response = await post("/reasoning", { text: "Checking the plan." });

    expect(response.status).toBe(200);
    expect(service.recordSandboxReasoning).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: TURN_ID }),
      "Checking the plan.",
    );
  });

  it("refuses an empty summary", async () => {
    const response = await post("/reasoning", { text: "" });

    expect(response.status).toBe(400);
  });
});

describe("POST /turns/:turnId/stall", () => {
  it("records a valid stall event from the sandbox runner", async () => {
    const event = {
      pattern: "poll_no_progress",
      tools: ["get_image"],
      count: 3,
      strike: 1,
      action: "nudged",
    };

    const response = await post("/stall", event);

    expect(response.status).toBe(200);
    expect(service.recordSandboxStall).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: TURN_ID }),
      event,
    );
  });

  it("refuses malformed stall payloads", async () => {
    const response = await post("/stall", {
      pattern: "unknown_pattern",
      tools: [],
      count: 0,
      strike: 1,
      action: "nudged",
    });

    expect(response.status).toBe(400);
  });
});

describe("POST /turns/:turnId/tools/:capability typed tool errors", () => {
  it("preserves HTTP 409 and attaches a conflict toolError payload", async () => {
    service.runSandboxTool.mockRejectedValueOnce(
      conflict("Table identifier already exists"),
    );

    const response = await post("/tools/create_table", {
      toolCallId: "call_1",
      input: { title: "Investors" },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      message: "Table identifier already exists",
      toolError: {
        kind: "conflict",
        status: 409,
        retryable: true,
      },
    });
  });

  it("carries underlying busy kind and status through SokoBotImageRefusedError", async () => {
    service.runSandboxTool.mockRejectedValueOnce(
      new SokoBotImageRefusedError(
        "This project already has 3 images being generated. Wait for one to finish.",
        {
          cause: tooManyRequests(
            "This project already has 3 images being generated. Wait for one to finish.",
            { kind: "image_studio_project_busy" },
          ),
        },
      ),
    );

    const response = await post("/tools/generate_image", {
      toolCallId: "call_2",
      input: { prompt: "banner" },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: "image_studio_project_busy",
      toolError: {
        kind: "busy",
        status: 429,
        coreKind: "image_studio_project_busy",
        retryable: true,
      },
    });
  });

  it("keeps SOKO_BOT_TURN_INACTIVE untouched without toolError", async () => {
    service.runSandboxTool.mockRejectedValueOnce(
      conflict("Turn is not active", {
        kind: CORE_API_ERROR_KINDS.SOKO_BOT_TURN_INACTIVE,
      }),
    );

    const response = await post("/tools/create_table", {
      toolCallId: "call_3",
      input: {},
    });

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.kind).toBe(CORE_API_ERROR_KINDS.SOKO_BOT_TURN_INACTIVE);
    expect(body.toolError).toBeUndefined();
  });

  it("classifies investor_warm_paths timeouts using research input (uncertain when paid, transient when read-only)", async () => {
    const contactId = "0196a001-0001-7001-8001-000000000011";
    service.runSandboxTool
      .mockRejectedValueOnce(
        new SokoBotToolTimeoutError(
          "investor_warm_paths timed out after 90000ms",
        ),
      )
      .mockRejectedValueOnce(
        new SokoBotToolTimeoutError(
          "investor_warm_paths timed out after 90000ms",
        ),
      );

    const paidResponse = await post("/tools/investor_warm_paths", {
      toolCallId: "call_paid",
      input: { contactId, research: true },
    });
    const readResponse = await post("/tools/investor_warm_paths", {
      toolCallId: "call_read",
      input: { contactId, research: false },
    });

    expect(paidResponse.status).toBe(422);
    expect(await paidResponse.json()).toMatchObject({
      toolError: { kind: "uncertain", retryable: false },
    });
    expect(readResponse.status).toBe(422);
    expect(await readResponse.json()).toMatchObject({
      toolError: { kind: "transient", retryable: true },
    });
  });
});
