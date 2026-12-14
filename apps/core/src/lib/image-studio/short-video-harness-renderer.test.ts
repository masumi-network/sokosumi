import { describe, expect, it } from "vitest";
import {
  buildOverlayHtml,
  pickShortVideoLogoAsset,
} from "./short-video-harness-renderer";

describe("short-video-harness-renderer logo selection", () => {
  it("prefers logo-light.png when present, falling back to logo-dark.png and logo.png", () => {
    expect(
      pickShortVideoLogoAsset({
        "logo-light.png": Buffer.from("a"),
        "logo-dark.png": Buffer.from("b"),
      }),
    ).toBe("logo-light.png");
    expect(
      pickShortVideoLogoAsset({
        "logo-dark.png": Buffer.from("b"),
        "logo.png": Buffer.from("c"),
      }),
    ).toBe("logo-dark.png");
    expect(pickShortVideoLogoAsset({ "logo.png": Buffer.from("c") })).toBe(
      "logo.png",
    );
    expect(pickShortVideoLogoAsset({})).toBeNull();
  });

  it("wraps dark-ink logos in a light pill while rendering light-ink logos directly", () => {
    const darkLogoHtml = buildOverlayHtml({
      headline: "See what ships",
      accent: "#11f250",
      logoAsset: "logo-dark.png",
      isFirstBeat: true,
    });
    expect(darkLogoHtml).toContain(
      '<div class="logo-pill"><img class="logo" src="asset:logo-dark.png"',
    );

    const lightLogoHtml = buildOverlayHtml({
      headline: "See what ships",
      accent: "#ff51ff",
      logoAsset: "logo-light.png",
      isFirstBeat: true,
    });
    expect(lightLogoHtml).toContain(
      '<img class="logo" src="asset:logo-light.png"',
    );
    expect(lightLogoHtml).not.toContain('<div class="logo-pill">');
  });
});
