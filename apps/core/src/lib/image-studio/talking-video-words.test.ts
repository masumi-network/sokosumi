import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({ getEnv: () => ({ FAL_KEY: "key" }) }));

const { timeSpokenWords, withScriptSpelling } = await import(
  "./talking-video-words"
);

const HEARD = [
  { text: "Calcom", start: 0.1, end: 0.6 },
  { text: "works.", start: 0.7, end: 1.1 },
];

describe("withScriptSpelling", () => {
  it("keeps the script's spelling when the words line up", () => {
    expect(withScriptSpelling(HEARD, "[excited] Cal.com works.")).toEqual([
      { text: "Cal.com", start: 0.1, end: 0.6 },
      { text: "works.", start: 0.7, end: 1.1 },
    ]);
  });

  it("keeps the transcript when the script has another number of words", () => {
    expect(withScriptSpelling(HEARD, "Cal.com just works.")).toEqual(HEARD);
  });

  it("never shifts a word onto a different cue when a deletion and insertion cancel out", () => {
    const heard = [
      { text: "Open", start: 0, end: 0.2 },
      { text: "today", start: 0.25, end: 0.5 },
      { text: "only.", start: 0.6, end: 1 },
    ];
    expect(withScriptSpelling(heard, "Open the app.")).toEqual(heard);
  });

  it("restores a split brand name over the complete span of its spoken parts", () => {
    const heard = [
      { text: "Cal", start: 0.1, end: 0.3 },
      { text: "com", start: 0.3, end: 0.6 },
      HEARD[1]!,
    ];
    expect(withScriptSpelling(heard, "[upbeat] Cal.com works.")).toEqual([
      { text: "Cal.com", start: 0.1, end: 0.6 },
      HEARD[1],
    ]);
  });
});

describe("timeSpokenWords", () => {
  const fetchMock = vi.fn();
  beforeEach(() => vi.stubGlobal("fetch", fetchMock));
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  const input = {
    audioUrl: "https://v3b.fal.media/files/voice.mp3",
    script: "Cal.com works.",
    languageCode: "en",
  };

  it("returns the spoken words and leaves the spaces between them out", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        words: [
          { text: "Calcom", type: "word", start: 0.1, end: 0.6 },
          { text: " ", type: "spacing", start: 0.6, end: 0.7 },
          { text: "works.", type: "word", start: 0.7, end: 1.1 },
        ],
      }),
    );

    expect(await timeSpokenWords(input)).toEqual([
      { text: "Cal.com", start: 0.1, end: 0.6 },
      { text: "works.", start: 0.7, end: 1.1 },
    ]);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://fal.run/fal-ai/elevenlabs/speech-to-text/scribe-v2",
    );
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({
      audio_url: input.audioUrl,
      language_code: "en",
      tag_audio_events: false,
      diarize: false,
    });
  });

  it("returns no words when the service refuses or cannot be reached", async () => {
    fetchMock.mockResolvedValueOnce(new Response("no", { status: 403 }));
    expect(await timeSpokenWords(input)).toEqual([]);

    fetchMock.mockRejectedValueOnce(new Error("network"));
    expect(await timeSpokenWords(input)).toEqual([]);
  });

  it("uses adjacent word boundaries to retain a partially timed sentence and prevent overlap", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        words: [
          { type: "word", text: "Try", start: 0, end: 0.45 },
          { type: "word", text: "this.", start: 0.4, end: 0.71 },
          { type: "word", text: "Then", start: 0.9, end: null },
          { type: "word", text: "tap.", start: 1.1, end: 1.5 },
        ],
      }),
    );
    expect(
      await timeSpokenWords({ ...input, script: "Try this. Then tap." }),
    ).toEqual([
      { text: "Try", start: 0, end: 0.4 },
      { text: "this.", start: 0.4, end: 0.71 },
      { text: "Then", start: 0.9, end: 1.1 },
      { text: "tap.", start: 1.1, end: 1.5 },
    ]);
  });

  it("rejects a reversed clock instead of cutting a beat backwards", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        words: [
          { type: "word", text: "Calcom", start: 0.1, end: 0.6 },
          { type: "word", text: "works.", start: 0.05, end: 1.1 },
        ],
      }),
    );
    expect(await timeSpokenWords(input)).toEqual([]);
  });
});
