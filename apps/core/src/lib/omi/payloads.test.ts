import { describe, expect, it } from "vitest";
import {
  formatOmiSegments,
  isValidOmiDate,
  mergeOmiTranscript,
  parseOmiDevConversationsResponse,
  parseOmiWebhookJson,
  toOmiLocalDate,
} from "./payloads";

describe("Omi payload parsers", () => {
  it("parses real-time transcript segment arrays and merges consecutive speaker turns", () => {
    const parsed = parseOmiWebhookJson([
      {
        text: "Let's ship the Omi beta tab",
        speaker: "SPEAKER_00",
        is_user: true,
        start: 0,
        end: 3.2,
      },
      {
        text: "before Friday evening.",
        speaker: "SPEAKER_00",
        is_user: true,
        start: 3.2,
        end: 5.8,
      },
      {
        text: "Sounds great, I will test webhooks.",
        speaker: "SPEAKER_01",
        is_user: false,
        start: 6.0,
        end: 9.4,
      },
    ]);

    expect(parsed.kind).toBe("transcript");
    if (parsed.kind !== "transcript") return;
    expect(parsed.durationSeconds).toBe(9);
    expect(parsed.transcript).toBe(
      "You: Let's ship the Omi beta tab before Friday evening.\nSPEAKER_01: Sounds great, I will test webhooks.",
    );
  });

  it("parses wrapped real-time transcript objects `{ segments: [...] }`", () => {
    const parsed = parseOmiWebhookJson({
      segments: [{ text: "Quick reminder to call Alex.", is_user: true }],
    });

    expect(parsed.kind).toBe("transcript");
    if (parsed.kind !== "transcript") return;
    expect(parsed.transcript).toBe("You: Quick reminder to call Alex.");
  });

  it("merges real-time transcript chunks without duplicating overlapping tails", () => {
    expect(mergeOmiTranscript("You: First line", "You: Second line")).toBe(
      "You: First line\nYou: Second line",
    );
    expect(mergeOmiTranscript("You: First line", "You: First line")).toBe(
      "You: First line",
    );
    expect(mergeOmiTranscript("You: First", "You: First and more words")).toBe(
      "You: First and more words",
    );
  });

  it("parses completed Omi memory webhooks and Developer API conversation lists", () => {
    const memoryPayload = {
      id: "conv_123",
      started_at: "2026-12-10T14:00:00.000Z",
      finished_at: "2026-12-10T14:04:30.000Z",
      transcript_segments: [
        { text: "We should lower transcription cost.", is_user: true },
      ],
      structured: {
        title: "Cost review",
        overview: "Reviewed AI transcription pricing.",
        category: "work",
        action_items: [{ description: "Enable gpt-4o-mini-transcribe" }],
      },
    };

    const webhookParsed = parseOmiWebhookJson(memoryPayload);
    expect(webhookParsed.kind).toBe("memory");
    if (webhookParsed.kind !== "memory") return;
    expect(webhookParsed.memory.externalId).toBe("conv_123");
    expect(webhookParsed.memory.durationSeconds).toBe(270);
    expect(webhookParsed.memory.title).toBe("Cost review");
    expect(webhookParsed.memory.actionItems).toEqual([
      "Enable gpt-4o-mini-transcribe",
    ]);

    const apiList = parseOmiDevConversationsResponse({
      conversations: [memoryPayload],
    });
    expect(apiList).toHaveLength(1);
    expect(apiList[0]?.externalId).toBe("conv_123");
  });

  it("formats local dates in Europe/Berlin and rejects impossible calendar dates", () => {
    // 23:30 UTC on Dec 10 is 00:30 CET on Dec 11 in Europe/Berlin.
    expect(toOmiLocalDate(new Date("2026-12-10T23:30:00.000Z"))).toBe(
      "2026-12-11",
    );
    expect(isValidOmiDate("2026-12-11")).toBe(true);
    expect(isValidOmiDate("2026-02-31")).toBe(false);
    expect(isValidOmiDate("not-a-date")).toBe(false);
    expect(formatOmiSegments([])).toBe("");
  });
});
