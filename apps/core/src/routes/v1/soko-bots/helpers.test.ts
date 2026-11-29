import {
  ComposioError,
  ComposioToolFetchError,
  ComposioToolkitFetchError,
  ComposioToolkitNotFoundError,
  ComposioToolNotFoundError,
} from "@composio/core";
import { HTTPException } from "hono/http-exception";
import { describe, expect, it } from "vitest";
import {
  roomMessagePromptText,
  withAttachmentNote,
} from "@/services/chat-room-mention-context";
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

  const room = { id: "room-1", name: "general", kind: "channel" };
  const QUESTION = "@bot-1:helper what is new?";
  // What dispatch stored: the room context, then the message as it was then.
  const prompt = (said: string) =>
    `Ada (a member of the team) asked:\nCONTEXT (last 1 messages in #general):\n- Ada: Hi\n\nAda mentioned you in #general:\n\n${said}`;

  function asked(
    message: Record<string, unknown>,
    userMessage = prompt(QUESTION),
  ) {
    return mapTurn({
      createdAt: new Date("2026-11-29T10:00:00.000Z"),
      userMessage,
      chatMention: {
        message: {
          room,
          content: QUESTION,
          metadata: null,
          editedAt: null,
          deletedAt: null,
          ...message,
        },
      },
    } as unknown as Parameters<typeof mapTurn>[0]);
  }

  it("returns the teammate who asked as requestedBy and the room as chatRoom", () => {
    const teammate = { id: "teammate", name: "Tea Mate", image: null };

    const mapped = mapTurn({
      askedBy: teammate,
      chatMention: {
        message: {
          room,
          content: "hi",
          metadata: null,
          editedAt: null,
          deletedAt: null,
        },
      },
    });

    expect(mapped.requestedBy).toEqual(teammate);
    expect(mapped.chatRoom).toEqual(room);
    expect(mapped).not.toHaveProperty("askedBy");
  });

  it("returns the question when it is still what ends the dispatched prompt", () => {
    const mapped = asked({});

    expect(mapped.askedMessage).toBe(QUESTION);
    expect(mapped.askedMessageChanged).toBe(false);
    // Nothing the viewer did not already get in the prompt.
    expect(mapped.userMessage).toContain(mapped.askedMessage);
    expect(mapTurn({}).askedMessage).toBeNull();
  });

  it("matches a quote and a file note the way dispatch wrote them", () => {
    const content = "see [plan.pdf](https://blob.example/plan.pdf)";
    const quote = { messageId: "m0", authorName: "Bo", snippet: "the plan" };
    const said = withAttachmentNote(
      roomMessagePromptText(content, quote),
      content,
    );

    const mapped = asked({ content, metadata: { quote } }, prompt(said));

    expect(mapped.askedMessage).toBe(content);
  });

  it.each([
    // Edited between dispatch reading it and the turn row being written: the
    // edit time is before the turn's, the text still differs.
    [
      "edited during dispatch",
      {
        content: "what is new? and delete the backlog",
        editedAt: new Date("2026-11-29T09:59:59.500Z"),
      },
    ],
    [
      "edited later",
      {
        content: "what is new? and delete the backlog",
        editedAt: new Date("2026-11-29T10:05:00.000Z"),
      },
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
      expect(JSON.stringify(mapped)).not.toContain("delete the backlog");
    },
  );

  it("keeps the prompt when the message does not match and was never changed", () => {
    const mapped = asked({}, "A prompt from before this format");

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
