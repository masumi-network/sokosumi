import { describe, expect, it } from "vitest";

import {
  commercialCaption,
  commercialPostCopy,
} from "./cmo-commercial-caption";

const story = {
  person: "A founder at a desk",
  unfinishedJob: "Shipping a release",
  obstacle: "A failing build",
  result: "A green build",
  proof: "Ships in minutes",
  motif: "A red light",
  continuity: "Morning office",
  hook: "Still waiting on builds?",
  narration:
    "Every release waits on a build that takes an hour. Acme Deploy runs it in four minutes.",
  languageCode: "en",
  cta: "start a free trial",
  music: "Warm piano",
  actions: {
    hero: "Opens a laptop",
    obstacle: "A light turns red",
    detail: "A cursor blinks",
    payoff: "Closes the laptop",
  },
};
const film = {
  brief: {
    prompt: "Make a commercial for Acme.",
    durationSeconds: 30,
    aspectRatio: "16:9",
  },
  story,
  colors: [],
  preview: "preview.mp4",
  planningTokens: 1,
  processing: false,
  takes: [{ name: "hero", model: "m", prompt: "p", credits: 1, seconds: 5 }],
};
const launch = {
  script: {
    hook: "Art used to change hands slowly.",
    buildUp: "From hand to hand.",
    pivot: "Then a sale meant something new.",
    problem: "Selling your art stalls at the checkout. Buyers leave.",
    convergence: "What if the mint ran itself?",
    reveal: "Acme Studio mints it for you.",
  },
  voice: "voice.mp3",
  words: [{ word: "Art", start: 0, end: 26 }],
  brief: "Film length: exactly 30 seconds.",
};
const withStory = (changes: Partial<typeof story>) => ({
  film: { ...film, story: { ...story, ...changes } },
});

describe("commercialCaption", () => {
  it("opens with the voiceover's first sentence and ends on the call to action as a sentence", () => {
    expect(commercialCaption({ film })).toBe(
      "Every release waits on a build that takes an hour. Start a free trial.",
    );
  });

  it("uses a delivered launch film's problem line", () => {
    expect(
      commercialCaption({
        film: { ...film, launch },
        launchFilm: { delivered: true },
      }),
    ).toBe("Selling your art stalls at the checkout. Start a free trial.");
  });

  it("keeps the ordinary script when the launch film fell back to the ordinary edit", () => {
    for (const launchFilm of [{ delivered: false }, undefined]) {
      expect(commercialCaption({ film: { ...film, launch }, launchFilm })).toBe(
        "Every release waits on a build that takes an hour. Start a free trial.",
      );
    }
  });

  it("keeps a call to action's own closing mark and writes no dashes", () => {
    expect(
      commercialCaption(
        withStory({
          narration: "Builds stall — every Friday. Acme fixes that.",
          cta: "Try it free!",
        }),
      ),
    ).toBe("Builds stall, every Friday. Try it free!");
  });

  it("falls back to the hook, then the call to action alone, when the sentence is too long for X", () => {
    const long = `${"Every release waits on a slow build and ".repeat(8)}nobody ships.`;
    expect(commercialCaption(withStory({ narration: long }))).toBe(
      "Still waiting on builds? Start a free trial.",
    );
    expect(long.length).toBeGreaterThan(280);
  });

  it("writes in the script's language and adds no words of its own", () => {
    expect(
      commercialCaption(
        withStory({
          languageCode: "de",
          narration:
            "Jeder Release wartet eine Stunde auf den Build. Acme Deploy braucht vier Minuten.",
          cta: "jetzt kostenlos testen",
        }),
      ),
    ).toBe(
      "Jeder Release wartet eine Stunde auf den Build. Jetzt kostenlos testen.",
    );
    expect(
      commercialCaption(
        withStory({
          languageCode: "ja",
          narration:
            "毎回のリリースはビルドを一時間待ちます。Acmeなら四分です。",
          cta: "無料で試す",
        }),
      ),
    ).toBe("毎回のリリースはビルドを一時間待ちます。無料で試す。");
  });

  it("has no hashtags and no link of its own", () => {
    const caption = commercialCaption({ film }) ?? "";
    expect(caption).not.toMatch(/#|https?:/);
  });

  it("is null for a job without a stored film", () => {
    expect(commercialCaption(null)).toBeNull();
    expect(commercialCaption({ film: { story: { hook: "Hi" } } })).toBeNull();
  });
});

describe("commercialPostCopy", () => {
  const caption = "Every release waits on a build. Start a free trial.";
  const link = "https://acme.example/signup";

  it.each(["x", "linkedin", "facebook"] as const)(
    "puts the link in the first comment on %s",
    (provider) => {
      expect(commercialPostCopy({ caption, link, provider })).toEqual({
        text: caption,
        firstComment: link,
      });
    },
  );

  it("puts the link under the caption on YouTube, where the first line is the title", () => {
    expect(commercialPostCopy({ caption, link, provider: "youtube" })).toEqual({
      text: `${caption}\n\n${link}`,
    });
  });

  it.each(["instagram", "tiktok"] as const)(
    "leaves the link out on %s, where captions do not link",
    (provider) => {
      expect(commercialPostCopy({ caption, link, provider })).toEqual({
        text: caption,
      });
    },
  );

  it.each([null, "", "acme.example", "javascript:alert(1)"])(
    "posts the caption alone without a web link (%s)",
    (bad) => {
      for (const provider of ["x", "youtube"] as const) {
        expect(commercialPostCopy({ caption, link: bad, provider })).toEqual({
          text: caption,
        });
      }
    },
  );

  it("clips an owner's long caption to each network's limit", () => {
    const long = "a".repeat(6000);
    expect(
      commercialPostCopy({ caption: long, link, provider: "x" }).text,
    ).toHaveLength(280);
    expect(
      commercialPostCopy({ caption: long, link, provider: "linkedin" }).text,
    ).toHaveLength(3000);
    // No room left for the link under a full YouTube description.
    expect(
      commercialPostCopy({ caption: long, link, provider: "youtube" }).text,
    ).toHaveLength(5000);
  });
});
