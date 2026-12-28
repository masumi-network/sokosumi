import { describe, expect, it } from "vitest";

import {
  DEFAULT_TALKING_VIDEO_VOICE,
  posesAsCustomerTestimonial,
  readTalkingVideoSettings,
  resolveTalkingVideoVoice,
  TALKING_VIDEO_PRESENTERS,
  TALKING_VIDEO_VOICE_GENDERS,
} from "./talking-video";

describe("readTalkingVideoSettings", () => {
  it("reads a saved story only for its vertical voiceover", () => {
    const storyboard = {
      beats: [
        {
          kind: "hook",
          title: "Check your fees.",
          kicker: "",
          detail: "",
          source: 0,
          focus: 50,
        },
      ],
      cta: "",
    };
    const settings = {
      format: "voiceover",
      shape: "9:16",
      direction: "  Emphasize fees.  ",
      storyboard,
    };
    expect(readTalkingVideoSettings(settings)).toMatchObject({
      direction: "Emphasize fees.",
      storyboard,
    });
    for (const patch of [
      { format: "launch" },
      { shape: "4:5" },
      { storyboard: { beats: [{ title: "Missing fields" }] } },
      { storyboard: undefined },
    ]) {
      expect(
        readTalkingVideoSettings({ ...settings, ...patch }),
      ).not.toHaveProperty("storyboard");
    }
  });
});

describe("posesAsCustomerTestimonial", () => {
  it.each([
    "I've been using this cream for three weeks and my skin is clear.",
    "As a customer, I can tell you it works.",
    "I bought it last month. Best decision ever.",
    "Since I started using it, I sleep better.",
    "It changed my life.",
    "Als Kundin kann ich es nur empfehlen.",
    "Seit ich die App nutze, spare ich Zeit.",
    "Como cliente, lo recomiendo.",
  ])("refuses a customer's account: %s", (script) => {
    expect(posesAsCustomerTestimonial(script)).toBe(true);
  });

  it.each([
    "Stop scrolling. We built a planner that does your Monday for you.",
    "Three things nobody tells you about cold brew. Number one: grind size.",
    "Our customers save four hours a week. Here is how it works.",
    "Wir haben eine App gebaut, die deine Woche plant.",
  ])("lets the brand speak for itself: %s", (script) => {
    expect(posesAsCustomerTestimonial(script)).toBe(false);
  });
});

describe("resolveTalkingVideoVoice", () => {
  it("pairs every stock presenter with a matching-gender default voice", () => {
    for (const stock of TALKING_VIDEO_PRESENTERS) {
      expect(TALKING_VIDEO_VOICE_GENDERS[stock.voice]).toBe(stock.gender);
      expect(resolveTalkingVideoVoice({ kind: "stock", id: stock.id })).toBe(
        stock.voice,
      );
    }
  });

  it("replaces an opposite-gender voice on a stock presenter with their paired voice", () => {
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "jonas" }, "Sarah"),
    ).toBe("Chris");
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "leo" }, "Alice"),
    ).toBe("Liam");
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "maya" }, "Brian"),
    ).toBe("Sarah");
  });

  it("keeps same-gender, neutral, and owner-photo requested voices", () => {
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "jonas" }, "Brian"),
    ).toBe("Brian");
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "jonas" }, "River"),
    ).toBe("River");
    expect(
      resolveTalkingVideoVoice({ kind: "stock", id: "maya" }, "Alice"),
    ).toBe("Alice");
    expect(resolveTalkingVideoVoice({ kind: "file" }, "Brian")).toBe("Brian");
    expect(resolveTalkingVideoVoice({ kind: "file" })).toBe(
      DEFAULT_TALKING_VIDEO_VOICE,
    );
  });
});
