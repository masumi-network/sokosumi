import { marketingStrategyPlanSchema } from "@sokosumi/soko-bot";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

import { patchPlan, withPlanFormats } from "@/services/cmo-strategy.service";

describe("a plan entry naming a video's other shape", () => {
  const entry = (channel: string, format: string) => ({
    id: "w1-05",
    date: "2026-11-23",
    channel,
    title: "Roasted this morning",
    format,
    status: "idea" as const,
  });

  it("takes the plan's own format for it: a YouTube video is a Short", () => {
    const saved = withPlanFormats({
      calendar: [entry("youtube", "video")],
    } as never);
    expect(saved.calendar?.[0]?.format).toBe("short");
  });

  it("is refused when no plan format fits, pointing to alsoOn", () => {
    expect(() =>
      withPlanFormats({ calendar: [entry("x", "video")] } as never),
    ).toThrow(/alsoOn/);
  });
});

type Plan = Parameters<typeof patchPlan>[0];

const video = {
  id: "w1-03",
  date: "2026-11-21",
  time: "11:00",
  channel: "linkedin",
  title: "How Ebbets began with wool",
  format: "talking_video",
  status: "idea",
  alsoOn: ["instagram", "facebook", "youtube", "tiktok"],
};

const plan: Plan = marketingStrategyPlanSchema.parse({
  month: "2026-11",
  summary: "Wool jackets and jerseys for winter",
  goals: ["More jacket orders"],
  pillars: [],
  channels: [],
  calendar: [video],
});

describe("a patch that turns a talking video into another format", () => {
  it.each(["image", "video"])(
    "removes the old script, voice and presenter when changing to %s",
    (format) => {
      const before = marketingStrategyPlanSchema.parse({
        ...plan,
        calendar: [
          {
            ...video,
            script: "This old voice belongs only to the video.",
            voice: "Chris",
            presenter: "Maya",
          },
        ],
      });
      const patched = patchPlan(
        before,
        {
          calendar: [{ ...before.calendar[0], format }],
        },
        [],
      );
      for (const field of ["script", "presenter", "voice", "alsoOn"]) {
        expect(patched.calendar[0]).not.toHaveProperty(field);
      }
    },
  );

  it("drops the networks only a talking video goes out on", () => {
    const { alsoOn: _kept, ...sent } = { ...video, format: "video" };
    const patched = patchPlan(
      plan,
      { calendar: [sent] } as unknown as Parameters<typeof patchPlan>[1],
      [],
    );
    expect(patched.calendar[0]?.format).toBe("video");
    expect(patched.calendar[0]?.alsoOn).toBeUndefined();
  });

  it("keeps them while it stays a talking video", () => {
    const { alsoOn: _kept, ...sent } = { ...video, title: "Wool, 1988" };
    const patched = patchPlan(
      plan,
      { calendar: [sent] } as unknown as Parameters<typeof patchPlan>[1],
      [],
    );
    expect(patched.calendar[0]?.alsoOn).toEqual(video.alsoOn);
  });

  it("keeps a short's other networks when the patch changes its words", () => {
    const short = {
      id: "w1-04",
      date: "2026-11-22",
      channel: "tiktok",
      title: "Wool in the rain",
      format: "video",
      status: "idea",
      alsoOn: ["instagram", "youtube", "x"],
    };
    const withShort = marketingStrategyPlanSchema.parse({
      ...plan,
      calendar: [short],
    });
    const { alsoOn: _kept, ...sent } = { ...short, title: "Wool, wet" };
    const patched = patchPlan(
      withShort,
      { calendar: [sent] } as unknown as Parameters<typeof patchPlan>[1],
      [],
    );
    expect(patched.calendar[0]?.alsoOn).toEqual(short.alsoOn);
  });
});

describe("a patch that restores channels from leftOut", () => {
  it("prunes restored channels from inherited leftOut while keeping still-excluded channels", () => {
    const withExcluded = marketingStrategyPlanSchema.parse({
      ...plan,
      channels: [
        { channel: "linkedin", cadence: "2 a day", why: "Primary." },
        { channel: "x", cadence: "6 a day", why: "Primary." },
      ],
      leftOut: [
        { channel: "youtube", why: "Owner: Prioritize LinkedIn and X." },
        { channel: "tiktok", why: "Owner: Prioritize LinkedIn and X." },
        { channel: "facebook", why: "Owner: No Facebook for now." },
      ],
    });
    const patched = patchPlan(
      withExcluded,
      {
        channels: [
          { channel: "linkedin", cadence: "2 a day", why: "Primary." },
          { channel: "x", cadence: "6 a day", why: "Primary." },
          { channel: "youtube", cadence: "3 a week", why: "Restored." },
          { channel: "tiktok", cadence: "3 a week", why: "Restored." },
        ],
        calendar: [],
      } as unknown as Parameters<typeof patchPlan>[1],
      [],
    );
    expect(patched.channels.map((item) => item.channel)).toEqual([
      "linkedin",
      "x",
      "youtube",
      "tiktok",
    ]);
    expect(patched.leftOut).toEqual([
      { channel: "facebook", why: "Owner: No Facebook for now." },
    ]);
  });
});
