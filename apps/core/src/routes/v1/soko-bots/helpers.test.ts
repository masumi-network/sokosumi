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

function thrownStatus(error: unknown): number {
  try {
    mapIntegrationError(error);
  } catch (mapped) {
    if (mapped instanceof HTTPException) return mapped.status;
    throw mapped;
  }
}

describe("mapIntegrationError", () => {
  it("maps ComposioToolNotFoundError to 404", () => {
    expect(thrownStatus(new ComposioToolNotFoundError("missing tool"))).toBe(
      404,
    );
  });

  it("maps ComposioToolkitNotFoundError to 404", () => {
    expect(
      thrownStatus(new ComposioToolkitNotFoundError("missing toolkit")),
    ).toBe(404);
  });

  it("maps ComposioToolFetchError (401/5xx) to 422, not 404", () => {
    const error = new ComposioToolFetchError("Unable to retrieve tool", {
      cause: { status: 401 },
    });
    expect(thrownStatus(error)).toBe(422);
  });

  it("maps ComposioToolkitFetchError (401/5xx) to 422, not 404", () => {
    const error = new ComposioToolkitFetchError("Unable to retrieve toolkit", {
      cause: { status: 503 },
    });
    expect(thrownStatus(error)).toBe(422);
  });

  it("maps a generic ComposioError to 422", () => {
    expect(thrownStatus(new ComposioError("other failure"))).toBe(422);
  });

  it("maps wrapped upstream integration errors to 422", () => {
    expect(
      thrownStatus(new SokoBotIntegrationError("Composio (list tools): 401")),
    ).toBe(422);
  });

  it("maps wrapped not-found integration errors to 404", () => {
    expect(
      thrownStatus(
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

  const askedAt = new Date("2026-11-29T10:00:00.000Z");
  const room = { id: "room-1", name: "general", kind: "channel" };
  const viewerInRoom = { ...room, userMembers: [{ userId: "viewer" }] };
  const prompt = "CONTEXT (last 1 messages in #general):\n…";

  function asked(message: Record<string, unknown>) {
    return mapTurn({
      createdAt: askedAt,
      userMessage: prompt,
      chatMention: {
        message: {
          room: viewerInRoom,
          content: "@bot-1:helper what is new?",
          editedAt: null,
          deletedAt: null,
          ...message,
        },
      },
    } as Parameters<typeof mapTurn>[0]);
  }

  it("returns the teammate who asked as requestedBy and the room as chatRoom", () => {
    const teammate = { id: "teammate", name: "Tea Mate", image: null };

    const mapped = mapTurn({
      askedBy: teammate,
      chatMention: {
        message: {
          room: viewerInRoom,
          content: "hi",
          editedAt: null,
          deletedAt: null,
        },
      },
    });

    expect(mapped.requestedBy).toEqual(teammate);
    // The viewer's membership row stays off the wire.
    expect(mapped.chatRoom).toEqual(room);
    expect(mapped).not.toHaveProperty("askedBy");
  });

  it("returns what the person wrote as askedMessage, apart from the prompt built around it", () => {
    const mapped = asked({});

    expect(mapped.askedMessage).toBe("@bot-1:helper what is new?");
    expect(mapped.askedMessageChanged).toBe(false);
    expect(mapped.userMessage).toBe(prompt);
    expect(mapTurn({}).askedMessage).toBeNull();
  });

  it("keeps a message edited before the bot was asked", () => {
    const mapped = asked({ editedAt: new Date("2026-11-29T09:59:00.000Z") });

    expect(mapped.askedMessage).toBe("@bot-1:helper what is new?");
  });

  it.each([
    [
      "edited after the bot was asked",
      { editedAt: new Date("2026-11-29T10:05:00.000Z") },
    ],
    [
      "deleted",
      { content: "", deletedAt: new Date("2026-11-29T10:05:00.000Z") },
    ],
  ])(
    "sends no text for a message %s, only that it changed",
    (_label, change) => {
      const mapped = asked(change);

      expect(mapped.askedMessage).toBeNull();
      expect(mapped.askedMessageChanged).toBe(true);
      expect(mapped.userMessage).toBe(prompt);
    },
  );

  it("sends no chat text to a viewer outside the room it was written in", () => {
    const mapped = asked({ room: { ...room, userMembers: [] } });

    expect(mapped.askedMessage).toBeNull();
    expect(mapped.askedMessageChanged).toBe(false);
  });

  it("names the schedule a scheduled turn ran for, and null for other turns", () => {
    const schedule = { name: "Dreaming", systemKey: "dreaming" };

    const scheduled = mapTurn({ scheduleRun: { schedule } });

    expect(scheduled.schedule).toEqual(schedule);
    expect(scheduled).not.toHaveProperty("scheduleRun");
    expect(mapTurn({}).schedule).toBeNull();
  });
});
