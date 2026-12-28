import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { planVoiceover, readingTimings } from "./talking-video-edit";
import {
  directVoiceover,
  readVoiceoverStory,
  statLabelFits,
  voiceoverCard,
} from "./voiceover-story";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("ai", () => ({ generateText: generate, Output: { object: vi.fn() } }));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: () => ({
    providerOptions: { gateway: { only: ["vertex"] } },
  }),
}));

describe("a vertical voiceover", () => {
  it("uses separate timed shots even without a photo or a site", () => {
    const words = readingTimings(
      "The seats sold out. Check how many people are waiting before you open the next section for new reservations. Ask for a deposit.",
      11,
    );
    const plan = planVoiceover(words, 11)!;
    expect(plan.cuts.length).toBeGreaterThan(4);
    expect(plan.cuts.every((c) => c.end - c.start <= 3)).toBe(true);
    expect(plan.cuts.map((c) => c.picture)).toEqual(plan.cuts.map((_, i) => i));
    expect(plan.hookSeconds).toBe(0);
    expect(plan.captionBox).toBe(false);
  });
  it("keeps a complete opening thought when delivery spans two cuts", async () => {
    const words = readingTimings(
      "Approving posts does not authorize ads. Set the budget.",
      7,
    );
    const plan = planVoiceover(words, 7)!;
    expect(plan.cutSentence.slice(0, 2)).toEqual([0, 0]);
    generate.mockRejectedValueOnce(new Error("offline"));
    const story = await directVoiceover({ words, seconds: 7, pictures: [] });
    expect(story.beats[0]?.title).toBe(
      "Approving posts does not authorize ads.",
    );
    expect(readingTimings("Ask “how many?”").at(-1)?.text).toBe("many?”");
  });

  it("uses a shorter headline only when the director confirms the writer's proposal", async () => {
    const words = readingTimings(
      "Seats sell out. Reserve 20 seats. Ask your guests.",
      6,
    );
    const proposedHook = "Seat shortage";
    for (const title of [
      proposedHook,
      "An unrelated headline",
      "Seats sell out.",
    ]) {
      const beats = ["hook", "point", "point"].map((kind) => ({
        kind,
        title,
        kicker: "",
        source: 0,
        focus: 50,
        detail: "",
      }));
      generate.mockResolvedValueOnce({
        output: { beats, useProposedHook: title === proposedHook, cta: "" },
      });
      const result = await directVoiceover({
        words,
        seconds: 6,
        pictures: [],
        proposedHook,
      });
      expect(result.beats[0]?.title).toBe(
        title === proposedHook ? proposedHook : "Seats sell out.",
      );
    }
  });

  it.each([
    ["500+", "500"],
    ["-20%", "20"],
    ["5", "5%"],
    ["$20", "€20"],
  ])("does not change %s into %s", async (spoken, changed) => {
    const words = readingTimings(
      "Check first. Choose " + spoken + " seats.",
      3,
    );
    const card = {
      title: changed,
      kind: "stat",
      kicker: "",
      detail: "seats",
      source: 0,
      focus: 50,
    };
    generate.mockResolvedValueOnce({
      output: { beats: [card, card], cta: "Choose " + changed },
    });
    const result = await directVoiceover({ words, seconds: 3, pictures: [] });
    expect(result.beats[1]?.title).toBe("Choose " + spoken + " seats.");
    expect(result.cta).toBe("");
  });

  it("rejects a relabelled total when a comparison mentions the number alone", () => {
    expect(statLabelFits("committed buyers", "Only 100 buyers commit")).toBe(
      true,
    );
    expect(statLabelFits("uncommitted members", "not 5,000.")).toBe(false);
  });
  it("keeps the quantity out of the label shown before a reveal", async () => {
    const words = readingTimings("Check first. Reserve 20 seats.", 4);
    const card = {
      kind: "stat",
      title: "20",
      detail: "20 seats",
      kicker: "",
      source: 0,
      focus: 50,
    };
    generate.mockResolvedValueOnce({
      output: { beats: [card, card], cta: "" },
    });
    const result = await directVoiceover({ words, seconds: 4, pictures: [] });
    expect(result.beats[1]?.kind).toBe("point");
  });
  it("grounds the opening and each number in the voice and never accepts a fabricated total", async () => {
    const words = readingTimings(
      "Seats sell out. Reserve 20 seats. Ask your guests.",
      6,
    );
    const plan = planVoiceover(words, 6)!;
    const beat = {
      kind: "stat",
      title: "20",
      kicker: "",
      detail: "seats",
      source: 0,
      focus: 50,
    };
    generate.mockResolvedValueOnce({
      output: {
        beats: [
          { ...beat, kind: "hook", title: "999 beds" },
          beat,
          { ...beat, title: "300" },
        ],
        cta: "Reserve 999 rooms",
      },
    });
    const story = await directVoiceover({ words, seconds: 6, pictures: [] });
    expect(plan.cuts).toHaveLength(3);
    expect(story.beats.map((b) => b.title)).toEqual([
      "Seats sell out.",
      "20",
      "Ask your guests.",
    ]);
    expect(story.cta).toBe("");
    expect(readVoiceoverStory(JSON.parse(JSON.stringify(story)))).toEqual(
      story,
    );
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0 }),
    );
  });

  it("keeps the spoken lines on missing or incomplete direction", async () => {
    const words = readingTimings(
      "Seats sell out. Reserve 20 seats. Ask your guests.",
      6,
    );
    for (const reply of [
      Promise.resolve({ output: { beats: [], cta: "Unrelated" } }),
      null,
    ]) {
      if (reply) generate.mockReturnValueOnce(reply);
      else generate.mockRejectedValueOnce(new Error("Timeout"));
      const story = await directVoiceover({ words, seconds: 6, pictures: [] });
      expect(story.beats.map((b) => b.title)).toEqual([
        "Seats sell out.",
        "Reserve 20 seats.",
        "Ask your guests.",
      ]);
      expect(story.cta).toBe("");
    }
    expect(readVoiceoverStory({ beats: [{}] })).toBeUndefined();
  });
  it("rejects tiny, blurry and full-page evidence and never repeats a shot", async () => {
    const words = readingTimings(
      "Find a seat. Open the chart. Choose your row. Confirm your seat. Save the ticket. Show the ticket.",
      12,
    );
    const card = {
      kind: "product",
      title: "Seat chart",
      detail: "",
      kicker: "",
      source: 1,
      focus: 80,
    };
    const beats = [0, 1, 2, 3, 4, 4].map((source) => ({ ...card, source }));
    generate.mockResolvedValueOnce({
      output: { beats, cta: "Save your ticket" },
    });
    const blank = async (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: "#fff" } })
        .png()
        .toBuffer();
    const detail = await sharp(
      Buffer.from(
        '<svg width="900" height="1000"><rect width="900" height="1000" fill="white"/><path stroke="black" stroke-width="14" d="' +
          Array.from({ length: 20 }, (_, i) => "M0 " + i * 45 + "h900").join(
            " ",
          ) +
          '"/></svg>',
      ),
    )
      .png()
      .toBuffer();
    const inputs = [
      await blank(400, 420),
      await blank(900, 3000),
      await blank(900, 700),
    ];
    const invalid = await directVoiceover({
      words,
      seconds: 12,
      pictures: inputs,
    });
    expect(invalid.beats.every((b) => b.source === 0)).toBe(true);
    generate.mockResolvedValueOnce({
      output: {
        beats: beats.map((b) => ({ ...b, source: 1 })),
        cta: "Save your ticket",
      },
    });
    const valid = await directVoiceover({
      words,
      seconds: 12,
      pictures: [detail],
    });
    expect(valid.beats.map((b) => b.source)).toEqual([0, 1, 0, 0, 0, 0]);
    for (const kind of ["photo", "product"]) {
      generate.mockResolvedValueOnce({
        output: {
          beats: [
            "Seating",
            "Open chart",
            "Pick row",
            "Confirm",
            "Save",
            "Show ticket",
          ].map((title, index) => ({
            ...card,
            title,
            kind,
            source: index === 4 ? 0 : 1,
          })),
          cta: "",
        },
      });
      const result = await directVoiceover({
        words,
        seconds: 12,
        pictures: [detail],
      });
      expect(result.beats.map((b) => b.source)).toEqual(
        kind === "product" ? [0, 1, 1, 0, 0, 0] : [0, 1, 0, 0, 0, 0],
      );
    }
    const rendered = await voiceoverCard(valid.beats[1]!, [{ bytes: detail }]);
    expect(await sharp(rendered.image).metadata()).toMatchObject({
      width: 760,
      height: 532,
    });
  });

  it("preserves the AI director's chosen hook template variant through the storyboard", async () => {
    const words = readingTimings(
      "Seats sell out. Reserve 20 seats. Ask your guests.",
      6,
    );
    generate.mockResolvedValueOnce({
      output: {
        beats: [
          {
            kind: "hook",
            variant: "sheet",
            title: "Seats sell out.",
            kicker: "Booking",
            detail: "",
            source: 0,
            focus: 50,
          },
          {
            kind: "point",
            variant: "split",
            title: "Reserve 20 seats.",
            kicker: "",
            detail: "",
            source: 0,
            focus: 50,
          },
          {
            kind: "point",
            title: "Ask your guests.",
            kicker: "",
            detail: "",
            source: 0,
            focus: 50,
          },
        ],
        useProposedHook: false,
        cta: "Reserve seats",
      },
    });
    const story = await directVoiceover({ words, seconds: 6, pictures: [] });
    expect(story.beats[0]?.variant).toBe("sheet");
    expect(story.beats[1]?.variant).toBeUndefined();
    expect(readVoiceoverStory(JSON.parse(JSON.stringify(story)))).toEqual(
      story,
    );
    expect(await voiceoverCard(story.beats[0]!, [])).toMatchObject({
      kind: "hook",
      variant: "sheet",
    });

    generate.mockResolvedValueOnce({
      output: {
        beats: [
          {
            kind: "hook",
            variant: "monolith",
            title:
              "A deliberately oversized opening title that exceeds forty-two characters",
            kicker: "Booking",
            detail: "",
            source: 0,
            focus: 50,
          },
          {
            kind: "point",
            title: "Reserve 20 seats.",
            kicker: "",
            detail: "",
            source: 0,
            focus: 50,
          },
          {
            kind: "point",
            title: "Ask your guests.",
            kicker: "",
            detail: "",
            source: 0,
            focus: 50,
          },
        ],
        useProposedHook: false,
        cta: "Reserve seats",
      },
    });
    const fallbackHookStory = await directVoiceover({
      words,
      seconds: 6,
      pictures: [],
    });
    expect(fallbackHookStory.beats[0]?.variant).toBe("monolith");
  });
});
