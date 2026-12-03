import {
  ComposioError,
  ComposioToolFetchError,
  ComposioToolkitFetchError,
  ComposioToolkitNotFoundError,
  ComposioToolNotFoundError,
} from "@composio/core";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";

import { SokoBotIntegrationError } from "@/services/composio-integration-tools.service";

import { mapIntegrationError, mapTurn } from "./helpers";

async function thrownStatus(error: unknown): Promise<number> {
  try {
    return await mapIntegrationError(error);
  } catch (mapped) {
    if (mapped instanceof HTTPException) return mapped.status;
    throw mapped;
  }
}

describe("mapIntegrationError", async () => {
  it("maps ComposioToolNotFoundError to 404", async () => {
    expect(
      await thrownStatus(new ComposioToolNotFoundError("missing tool")),
    ).toBe(404);
  });

  it("maps ComposioToolkitNotFoundError to 404", async () => {
    expect(
      await thrownStatus(new ComposioToolkitNotFoundError("missing toolkit")),
    ).toBe(404);
  });

  it("maps ComposioToolFetchError (401/5xx) to 422, not 404", async () => {
    const error = new ComposioToolFetchError("Unable to retrieve tool", {
      cause: { status: 401 },
    });
    expect(await thrownStatus(error)).toBe(422);
  });

  it("maps ComposioToolkitFetchError (401/5xx) to 422, not 404", async () => {
    const error = new ComposioToolkitFetchError("Unable to retrieve toolkit", {
      cause: { status: 503 },
    });
    expect(await thrownStatus(error)).toBe(422);
  });

  it("maps a generic ComposioError to 422", async () => {
    expect(await thrownStatus(new ComposioError("other failure"))).toBe(422);
  });

  it("maps wrapped upstream integration errors to 422", async () => {
    expect(
      await thrownStatus(
        new SokoBotIntegrationError("Composio (list tools): 401"),
      ),
    ).toBe(422);
  });

  it("maps wrapped not-found integration errors to 404", async () => {
    expect(
      await thrownStatus(
        new SokoBotIntegrationError(
          "Composio (list tools): missing",
          "NOT_FOUND",
        ),
      ),
    ).toBe(404);
  });
});

describe("mapTurn", () => {
  it("gives owners the tool failure kind and keeps the stored diagnostic", () => {
    const toolCall = {
      status: "FAILED",
      errorKind: "provider_error",
      errorDetail: "Raw tool provider diagnostic",
    };
    expect(mapTurn({ toolCalls: [toolCall] }).toolCalls).toEqual([
      { ...toolCall, errorDetail: null },
    ]);
    expect(toolCall.errorDetail).toBe("Raw tool provider diagnostic");
  });

  it("keeps provider diagnostics out of the owner turn payload", () => {
    const turn = {
      errorKind: "GatewayInternalServerError",
      errorDetail: "Raw provider diagnostic",
    };
    expect(mapTurn(turn)).toMatchObject({
      errorKind: turn.errorKind,
      errorDetail: null,
    });
    expect(turn.errorDetail).toBe("Raw provider diagnostic");
  });

  it("returns the teammate who asked as requestedBy and the room as chatRoom", () => {
    const teammate = { id: "teammate", name: "Tea Mate", image: null };
    const room = { id: "room-1", name: "general", kind: "channel" };

    const mapped = mapTurn({
      askedBy: teammate,
      chatMention: { message: { room } },
    });

    expect(mapped.requestedBy).toEqual(teammate);
    expect(mapped.chatRoom).toEqual(room);
    expect(mapped).not.toHaveProperty("askedBy");
  });

  it("names the schedule a scheduled turn ran for, and null for other turns", () => {
    const schedule = { name: "Dreaming", systemKey: "dreaming" };

    const scheduled = mapTurn({ scheduleRun: { schedule } });

    expect(scheduled.schedule).toEqual(schedule);
    expect(scheduled).not.toHaveProperty("scheduleRun");
    expect(mapTurn({}).schedule).toBeNull();
  });
});
