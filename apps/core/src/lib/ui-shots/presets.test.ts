import { describe, expect, it } from "vitest";
import {
  frameTimes,
  planUiShots,
  projectScript,
  type StagePage,
  UI_SHOTS_FPS,
  type UiShotsSpec,
  uiShotsSeconds,
} from "./presets";

const page = (name: string, focus: StagePage["focus"] = null): StagePage => ({
  name,
  width: 1440,
  height: 2400,
  focus,
});

const spec = (overrides: Partial<UiShotsSpec> = {}): UiShotsSpec => ({
  shape: "16:9",
  style: "pan",
  stills: 0,
  ...overrides,
});

describe("a UI shots reel's frames and timing", () => {
  it("films one page twice, 4.5 s each, at 30 fps", () => {
    const plan = planUiShots(spec(), [page("p0")]);
    expect(plan.reel.map((shot) => shot.dur)).toEqual([4.5, 4.5]);
    expect(plan.seconds).toBe(9);
    expect(plan.frames).toBe(270);
    const times = frameTimes(plan);
    expect(times).toHaveLength(270);
    expect(times[0]).toBe(0);
    expect(times[1]).toBeCloseTo(1 / UI_SHOTS_FPS, 6);
    expect(times.at(-1)).toBeCloseTo(269 / 30, 6);
  });

  it("keeps a reel with an end card to 12 s", () => {
    const plan = planUiShots(
      spec({ endCard: { title: "Pricing", url: "example.com/pricing" } }),
      [page("p0"), page("p1"), page("p2")],
    );
    expect(plan.reel.map((shot) => [shot.move, shot.dur])).toEqual([
      ["track", 3],
      ["track", 3],
      ["track", 3],
      ["end", 3],
    ]);
    expect(plan.seconds).toBe(12);
    expect(plan.frames).toBe(360);
  });

  it("never runs past 12 s, whatever the style, pages or end card", () => {
    for (const style of ["pan", "arc", "macro"] as const)
      for (const pages of [1, 2, 3])
        for (const endCard of [undefined, { title: "A", url: "a.com" }]) {
          const shots = spec({ style, endCard });
          const plan = planUiShots(
            shots,
            Array.from({ length: pages }, (_, index) => page(`p${index}`)),
          );
          expect(plan.seconds).toBeLessThanOrEqual(12);
          expect(plan.seconds).toBe(uiShotsSeconds(shots, pages));
          expect(plan.frames).toBe(Math.round(plan.seconds * 30));
        }
  });

  it("orbits for an arc and drifts a short way for a macro", () => {
    const [arc] = planUiShots(spec({ style: "arc" }), [page("p0")]).reel;
    expect(arc).toMatchObject({
      move: "arc",
      from: { rz: -34 },
      to: { rz: -62 },
    });
    const [macro] = planUiShots(spec({ style: "macro" }), [page("p0")]).reel;
    expect(macro).toMatchObject({
      move: "track",
      from: { ox: 60 },
      to: { ox: -60 },
    });
  });

  it("sizes the frame by shape and scales the pan to it", () => {
    const tall = planUiShots(spec({ shape: "9:16" }), [page("p0")]);
    expect(tall.frame).toEqual({ width: 1080, height: 1920 });
    expect(tall.reel[0]).toMatchObject({ from: { ox: 90 }, to: { ox: -90 } });
    expect(planUiShots(spec({ shape: "1:1" }), [page("p0")]).frame).toEqual({
      width: 1080,
      height: 1080,
    });
  });

  it("aims at the focus element, at the kit's 1.5x scale", () => {
    const [shot] = planUiShots(spec(), [page("p0", { x: 400, y: 300 })]).reel;
    expect(shot).toMatchObject({ base: { scene: "p0", tx: 600, ty: 450 } });
  });

  it("takes stills part way through the shots, in turn", () => {
    const plan = planUiShots(spec({ stills: 4 }), [page("p0"), page("p1")]);
    expect(plan.stills.map((still) => still.scene)).toEqual([
      "p0",
      "p1",
      "p0",
      "p1",
    ]);
    expect(plan.stills.map((still) => still.ox)).toEqual([80, 80, -80, -80]);
  });
});

describe("the project script", () => {
  it("embeds the plan and end card as data, never as markup", () => {
    const endCard = {
      title: "</script><script>alert(1)</script>",
      url: "example.com",
    };
    const pages = [page("p0")];
    const script = projectScript(
      planUiShots(spec({ endCard }), pages),
      pages,
      endCard,
    );
    expect(script).not.toMatch(/<\/?script/i);
    expect(script).toContain("\\u003c/script>");
    expect(script).toContain('const PAGE = {"p0":[1440,2400]};');
  });
});
