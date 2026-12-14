import { describe, expect, it } from "vitest";
import { createAgentImageJobSchema } from "@/schemas/project-image-studio.schema";
import { headlineLayoutChecks, storySeamCheck } from "./ad-eval-checks";
import {
  remakeDirection,
  resolveStudioIntent,
  scenePrompt,
  studioSceneDirection,
} from "./studio-self-qa";

describe("Studio placement and pixel review", () => {
  const request = { prompt: "Coffee", idempotencyKey: "placement-only-test" };
  it.each([
    ["story", "9:16"],
    ["feed", "4:5"],
    ["square", "1:1"],
    ["landscape", "16:9"],
  ])("resolves %s before reservation", (placementId, aspectRatio) => {
    expect(
      createAgentImageJobSchema.parse({ ...request, placementId }).settings
        .aspectRatio,
    ).toBe(aspectRatio);
  });
  it("preserves an explicit canvas and reports conflicting or unsupported placements", () => {
    expect(
      createAgentImageJobSchema.parse({
        ...request,
        settings: { aspectRatio: "3:4" },
      }).settings.aspectRatio,
    ).toBe("3:4");
    expect(() =>
      createAgentImageJobSchema.parse({
        ...request,
        placementId: "story",
        settings: { aspectRatio: "4:5" },
      }),
    ).toThrow(/requires 9:16/);
    expect(
      createAgentImageJobSchema.safeParse({
        ...request,
        placementId: "invalid",
      }).success,
    ).toBe(false);
  });
  it("retains explicit clearance and one damaged subject if the tool omits them", () => {
    expect(
      resolveStudioIntent(
        "One broken chocolate square; top and bottom 15% clear",
        true,
      ),
    ).toEqual({
      subjectCount: 1,
      safeArea: { top: 0.15, bottom: 0.85, left: 0, right: 1 },
    });
    expect(resolveStudioIntent("Make one square PNG", false)).toEqual({});
    expect(
      studioSceneDirection({ subjectCount: 1 }, true, "one runner"),
    ).not.toContain("fissure");
    expect(
      studioSceneDirection({ subjectCount: 1 }, false, "one cracked tile"),
    ).toContain("one connected silhouette");
  });
  it("describes the scenery behind lettering without asking for a strip of sky", () => {
    const prompt = scenePrompt(
      "Reserve a high-contrast strip of open sky for “A band of sky”. No added panels, borders or vignettes.",
      {},
    );
    expect(prompt).toContain("naturally open area of sky");
    expect(prompt).toContain("“A band of sky”");
    expect(prompt).not.toContain("panels");
  });
  it("protects quoted copy when converting layout terminology", () => {
    const prompt = scenePrompt(
      "Dark horizontal strip, no border, horizontal band near the safe margin. Print “On the margin.”",
      { requiredLines: ["On the margin."] },
    );
    expect(
      remakeDirection(
        "Wrong “margin” and horizontal band. Retain the grooves.",
        {},
      ),
    ).toMatch(/Continue the same sky.*Retain the grooves/);
    expect(
      remakeDirection("Wrong “margin” and horizontal band.", {}),
    ).not.toMatch(/margin|band/);
    expect(prompt).toContain("“On the margin.”");
    expect(prompt.split("Print")[0]).not.toMatch(/strip|border|band|margin/i);
  });
  it("measures physical lines, clearance and height only on confident matching words", () => {
    const words = ["First", "light."].map((text, index) => ({
      text,
      confidence: 91,
      baseline: 0.1 + index / 5,
      box: {
        top: 0.06 + index / 5,
        bottom: 0.1 + index / 5,
        left: 0.3,
        right: 0.4,
      },
    }));
    const intent = {
      requiredLines: ["First light."],
      lineLock: "single" as const,
      safeArea: { top: 0.2, bottom: 0.8, left: 0, right: 1 },
    };
    expect(headlineLayoutChecks(words, intent).map((f) => f.pass)).toEqual([
      false,
      true,
      false,
    ]);
    expect(
      headlineLayoutChecks(
        words.map((w) => ({ ...w, confidence: 20 })),
        intent,
      ).every((f) => f.pass === null),
    ).toBe(true);
    expect(
      headlineLayoutChecks(
        words.map((w, i) => ({
          ...w,
          baseline: 0.5,
          box: {
            top: 0.45,
            bottom: 0.5,
            left: 0.2 + i / 5,
            right: 0.3 + i / 5,
          },
        })),
        intent,
      ).every((f) => f.pass === true),
    ).toBe(true);
  });
  it("flags paired flat caps and stays undecided on a lone horizon", () => {
    const rgb = Buffer.alloc(64 * 100 * 3, 128);
    expect(storySeamCheck(rgb, 64, 100).pass).toBe(true);
    rgb.fill(0, 0, 64 * 12 * 3);
    expect(storySeamCheck(rgb, 64, 100).pass).toBeNull();
    rgb.fill(0, 64 * 88 * 3);
    expect(storySeamCheck(rgb, 64, 100).pass).toBeNull();
    for (let y = 30; y < 70; y++)
      for (let x = 0; x < 64; x += 2)
        rgb.fill(24, (y * 64 + x) * 3, (y * 64 + x + 1) * 3);
    expect(storySeamCheck(rgb, 64, 100).pass).toBe(false);
  });
});
