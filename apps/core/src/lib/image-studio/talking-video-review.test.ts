import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { planShortVideo } from "./talking-video-edit";
import { reviewEdit } from "./talking-video-review";

const { generateText, inspect } = vi.hoisted(() => ({
  generateText: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("ai", () => ({
  generateText,
  Output: { object: ({ schema }: { schema: z.ZodType }) => schema },
}));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(() => ({
    providerOptions: { gateway: { only: ["vertex"] } },
  })),
}));
vi.mock("./video-review", async (original) => ({
  ...(await original<typeof import("./video-review")>()),
  inspectVideoMaster: inspect,
  MAX_REVIEW_SAMPLES: 96,
}));

const words = [
  { text: "Wait.", start: 0.5, end: 1.2 },
  { text: "Go!", start: 2.5, end: 3.3 },
];
const plan = planShortVideo(words, 3.5, {
  format: "voiceover",
  pictures: 2,
  page: false,
  endCard: true,
})!;
const sheet = Buffer.from("actual master");
const run = () =>
  reviewEdit("edited.mp4", plan, {
    words,
    hookLine: "Your move",
    endCard: { text: "example.com" },
  });
beforeEach(() => {
  inspect.mockReset().mockResolvedValue({ sheets: [sheet], defects: [] });
  generateText.mockReset();
});

it("matches source words to the output clock even after silence is cut and reviews the logo hold", async () => {
  generateText.mockImplementation(async ({ messages }) => {
    const { beats } = JSON.parse(messages[0].content[0].text);
    expect(beats.map((beat: { line: string }) => beat.line)).toEqual([
      "Wait.",
      "Go!",
      "example.com",
    ]);
    expect(beats[1].start).toBeCloseTo(0.86);
    expect(beats[2].start).toBeCloseTo(plan.speechSeconds);
    expect(beats[0].captions).toContain("Wait.");
    expect(beats[2].captions.every((text: unknown) => text === null)).toBe(
      true,
    );
    expect(beats[0].overlays).toContain("Your move");
    expect(messages[0].content[1]).toMatchObject({
      type: "image",
      image: sheet,
    });
    return {
      output: {
        frames: beats.flatMap((beat: { frames: string[] }) =>
          beat.frames.map((id) => ({
            id,
            issue: id === "B2.1" ? "mismatch" : "ok",
            reuse: 0,
          })),
        ),
      },
    };
  });
  const failures = await run();
  expect(sokoBotModelRequest).toHaveBeenCalledWith({
    role: "judge",
    model: "google/gemini-3.8-flash",
  });
  expect(failures).toEqual([
    expect.objectContaining({ beat: 2, issue: "mismatch" }),
  ]);
  expect(generateText).toHaveBeenCalledWith(
    expect.objectContaining({
      maxRetries: 0,
      providerOptions: {
        gateway: { only: ["vertex"] },
        google: { thinkingConfig: { thinkingLevel: "low" } },
      },
    }),
  );
});

function verdicts(messages: { content: { text: string }[] }[]) {
  const { beats } = JSON.parse(messages[0]!.content[0]!.text);
  return beats.flatMap((beat: { frames: string[] }) =>
    beat.frames.map((id) => ({ id, issue: "ok", reuse: 0 })),
  );
}

it("caps frames locally without putting maxItems in the Vertex request", async () => {
  generateText.mockImplementation(async ({ messages, output }) => {
    const schema: z.ZodType = output;
    const frames = verdicts(messages);
    expect(z.toJSONSchema(schema).properties?.frames).not.toHaveProperty(
      "maxItems",
    );
    expect(
      schema.safeParse({ frames: Array(96).fill(frames[0]) }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ frames: Array(97).fill(frames[0]) }).success,
    ).toBe(false);
    return { output: { frames } };
  });
  expect(await run()).toEqual([]);
});

it.each([
  "missing",
  "out of order",
  "duplicate",
  "invented source",
  "unknown issue",
])("refuses a %s frame verdict", async (bad) => {
  generateText.mockImplementation(async ({ messages }) => {
    const frames = verdicts(messages);
    if (bad === "missing") frames.pop();
    if (bad === "out of order") frames.reverse();
    if (bad === "duplicate") frames[1] = frames[0];
    if (bad === "invented source") frames[1].reuse = 40;
    if (bad === "unknown issue") frames[1].issue = "maybe";
    return { output: { frames } };
  });
  await expect(run()).rejects.toThrow();
  expect(generateText).toHaveBeenCalledTimes(1);
});

it("keeps a mechanical rejection even when vision approves every tile", async () => {
  inspect.mockResolvedValue({
    sheets: [sheet],
    defects: [{ beat: 2, reason: "blank frames" }],
  });
  generateText.mockImplementation(async ({ messages }) => ({
    output: { frames: verdicts(messages) },
  }));
  expect(await run()).toEqual([
    expect.objectContaining({ beat: 2, issue: "defect" }),
  ]);
});

it("does not call the judge if another worker took the lease or used the budget", async () => {
  await expect(
    reviewEdit("edited.mp4", plan, {
      words,
      hookLine: null,
      withReview: async () => {
        throw new Error("lease expired");
      },
    }),
  ).rejects.toThrow("lease expired");
  expect(generateText).not.toHaveBeenCalled();
});

it("does not silently skip the last beats in an oversized edit", async () => {
  await expect(
    reviewEdit(
      "edited.mp4",
      { ...plan, cuts: Array(97).fill(plan.cuts[0]) },
      { words, hookLine: null },
    ),
  ).rejects.toThrow("Too many video beats");
  expect(inspect).not.toHaveBeenCalled();
  expect(generateText).not.toHaveBeenCalled();
});

it("reports the caption active on the selected frame at a cue boundary", async () => {
  generateText.mockImplementation(async ({ messages }) => {
    const { beats } = JSON.parse(messages[0].content[0].text);
    expect(beats[0].captions).toEqual([
      "First",
      "First",
      "Second",
      "Second",
      "Second",
    ]);
    return { output: { frames: verdicts(messages) } };
  });
  await reviewEdit(
    "edited.mp4",
    {
      ...plan,
      cuts: [{ shot: "camera", start: 0, end: 0.98, zoom: 1 }],
      durationSeconds: 0.98,
      captions: [
        { start: 0, end: 0.5, active: 0, words: ["First"] },
        { start: 0.5, end: 0.98, active: 0, words: ["Second"] },
      ],
    },
    { words, hookLine: null },
  );
});
