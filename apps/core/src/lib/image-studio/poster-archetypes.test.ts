import { describe, expect, it } from "vitest";
import {
  allPosterArchetypesMenu,
  matchPosterArchetypes,
  POSTER_ARCHETYPE_IDS,
  POSTER_ARCHETYPES,
  posterArchetypeBrief,
} from "./poster-archetypes";

const ids = (
  ...args: Parameters<typeof matchPosterArchetypes>
): [string, string] => {
  const [first, second] = matchPosterArchetypes(...args);
  return [first.id, second.id];
};

describe("poster archetypes", () => {
  it("describes all nine archetypes as art direction without em dashes or markup", () => {
    expect(POSTER_ARCHETYPE_IDS).toHaveLength(9);
    for (const id of POSTER_ARCHETYPE_IDS) {
      const brief = posterArchetypeBrief(POSTER_ARCHETYPES[id]);
      expect(brief).toContain(id);
      expect(brief).not.toMatch(/[—–]/);
      expect(brief).not.toMatch(/<\/?(div|section|style)\b/i);
    }
    expect(POSTER_ARCHETYPES.metric_data_poster.layout).toContain(
      "35 to 42 percent",
    );
    expect(POSTER_ARCHETYPES.metric_data_poster.typography).toContain(
      "tabular-nums",
    );
  });

  it("returns two distinct archetypes matched to what the piece is about", () => {
    const [first, second] = ids(
      { mode: "still", text: "We cut onboarding time by 42% for 1,300 teams" },
      [],
      [],
    );
    expect(first).toBe("metric_data_poster");
    expect(second).not.toBe(first);
    expect(
      ids({ mode: "still", text: "The old way vs the new way" }, [], [])[0],
    ).toBe("split_contrast_poster");
    expect(
      ids(
        { mode: "still", text: "A plain opinion", format: "quote_card" },
        [],
        [],
      )[0],
    ).toBe("editorial_quote_poster");
  });

  it("offers the product spotlight only when a real site capture exists", () => {
    const piece = { mode: "still", text: "Our new dashboard feature" } as const;
    expect(ids(piece, [], [])).not.toContain("product_ui_spotlight");
    expect(ids(piece, [], ["logo.png", "site-1.png"])[0]).toBe(
      "product_ui_spotlight",
    );
  });

  it("penalizes the channel's last three archetypes, newest hardest", () => {
    const piece = {
      mode: "still",
      text: "Revenue grew 42% this quarter",
    } as const;
    expect(ids(piece, [], [])[0]).toBe("metric_data_poster");
    expect(ids(piece, ["metric_data_poster"], [])[0]).not.toBe(
      "metric_data_poster",
    );
    // The fourth most recent no longer counts.
    expect(
      ids(
        piece,
        [
          "editorial_quote_poster",
          "split_contrast_poster",
          "architecture_flow_poster",
          "metric_data_poster",
        ],
        [],
      )[0],
    ).toBe("metric_data_poster");
    // Third most recent: the weakest penalty, so it is still offered second.
    expect(ids(piece, ["a", "b", "metric_data_poster"], [])).toEqual([
      "swiss_editorial_poster",
      "metric_data_poster",
    ]);
  });

  it("leads a meme with meme framing and a carousel with the story arc", () => {
    const meme = ids({ mode: "meme", text: "When the deploy works" }, [], []);
    expect(meme[0]).toBe("meme_framing");
    expect(meme[1]).not.toBe("meme_framing");
    const deck = ids(
      { mode: "carousel", text: "How it works in 3 steps" },
      ["carousel_story_arc"],
      [],
    );
    expect(deck).toEqual(["carousel_story_arc", "architecture_flow_poster"]);
  });

  it("builds a full archetype menu flagging recent channel looks and missing site captures", () => {
    const menu = allPosterArchetypesMenu(
      "still",
      ["swiss_editorial_poster"],
      ["logo.png"],
    );
    expect(menu).toContain("swiss_editorial_poster");
    expect(menu).toContain("used recently on this channel, avoid repeating");
    expect(menu).toContain("product_ui_spotlight");
    expect(menu).toContain("requires real asset:site-*.png, none attached");
    expect(menu).not.toMatch(/[—–]/);
  });
});
