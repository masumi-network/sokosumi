import { RetryError } from "ai";
import { expect, it, vi } from "vitest";
import { AiGatewayBudgetError } from "@/lib/ai-gateway-budget";
import { incrementRedisRateLimit } from "@/lib/redis-rate-limit";
import { sokoBotModelRequest } from "@/lib/soko-bot/model-policy";
import { expectCoreLog } from "@/test/core-log";
import { briefSchema, nextTake, type Story } from "./commercial-board";
import { directCommercial, reviewCommercialTake } from "./commercial-direction";

const generate = vi.hoisted(() => vi.fn());
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: generate,
}));
vi.mock("@/lib/soko-bot/model-policy", () => ({
  sokoBotModelRequest: vi.fn(),
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: vi.fn(),
}));

const brief = briefSchema.parse({
  prompt: "Pack the travel mug.",
  cta: "Choose a colour",
});
const brand = "Leakproof lid. Holds 150 ml.";
const story: Story = {
  person: "Commuter in a blue coat",
  unfinishedJob: "Packing a bag",
  obstacle: "A damp notebook",
  result: "Dry pages",
  proof: "Leakproof lid",
  motif: "Squared paper",
  continuity: "Rain, blue hour",
  hook: "Another wet page?",
  narration:
    "Your notebook travels with your coffee. Give the mug a leakproof lid today.",
  languageCode: "en",
  cta: "Shop today",
  music: "Pizzicato",
  actions: {
    hero: "Check the notebook",
    obstacle: "Droplets bead",
    detail: "Rain hits glass",
    payoff: "Open a dry notebook",
  },
};

it("uses the brand as evidence and keeps the owner's CTA", async () => {
  generate.mockResolvedValueOnce({
    output: story,
    usage: { totalTokens: 700 },
  });
  const result = await directCommercial(brief, brand, ["#112244"]);
  expect(result.planningTokens).toBe(700);
  expect(result.story.cta).toBe(brief.cta);
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: expect.stringContaining(brand),
      maxRetries: 0,
      maxOutputTokens: 12000,
    }),
  );
});
it.each([
  { proof: "Free returns" },
  { narration: "Holds 50 ml" },
  { proof: "It changed my life." },
  { hook: "How do you keep the pages dry?" },
  { narration: "voice ".repeat(24) },
])(
  "rejects unsupported or overlong copy %j after 2 repair retries",
  async (variant) => {
    generate
      .mockResolvedValueOnce({
        output: { ...story, ...variant },
        usage: { totalTokens: 400 },
      })
      .mockResolvedValueOnce({
        output: { ...story, ...variant },
        usage: { totalTokens: 350 },
      })
      .mockResolvedValueOnce({
        output: { ...story, ...variant },
        usage: { totalTokens: 300 },
      });
    await expect(
      directCommercial(brief, brand + " It changed my life.", []),
    ).rejects.toThrow("Unsupported");
  },
);

it("counts the words of a narration written without spaces", async () => {
  generate.mockClear();
  const japanese = {
    ...story,
    languageCode: "ja",
    narration:
      "あなたのノートはいつもコーヒーと一緒に旅をします。今日からマグに漏れないふたを付けましょう。",
  };
  generate.mockResolvedValueOnce({
    output: japanese,
    usage: { totalTokens: 500 },
  });
  const result = await directCommercial(brief, brand, []);
  expect(result.story.narration).toBe(japanese.narration);
  expect(generate).toHaveBeenCalledTimes(1);

  generate.mockResolvedValue({
    output: { ...japanese, narration: "漏れないふた。" },
    usage: { totalTokens: 100 },
  });
  await expect(directCommercial(brief, brand, [])).rejects.toThrow(
    "Unsupported",
  );
  generate.mockReset();
});

it("repairs a non-verbatim proof and overlong hook in 1 targeted retry", async () => {
  generate.mockClear();
  generate
    .mockResolvedValueOnce({
      output: {
        ...story,
        proof: "Totally spill-free cap",
        hook: "How do you keep the pages dry?",
      },
      usage: { totalTokens: 500 },
    })
    .mockResolvedValueOnce({
      output: {
        ...story,
        proof: "  Leakproof   lid  ",
        hook: "Another wet page?",
      },
      usage: { totalTokens: 420 },
    });

  const result = await directCommercial(brief, brand, ["#112244"]);
  expect(result.planningTokens).toBe(920);
  expect(result.story.proof).toBe("Leakproof lid");
  expect(result.story.hook).toBe("Another wet page?");
  expect(generate).toHaveBeenCalledTimes(2);
  expect(generate.mock.calls[1]?.[0].prompt).toContain("verbatim substring");
  expect(generate.mock.calls[1]?.[0].prompt).toContain("Hook had 7 words");
});

it("judges the payoff against the original performer and retains the correction", async () => {
  const take = nextTake(brief, story, "payoff");
  generate.mockResolvedValueOnce({
    output: { accepted: false, reason: "Restore the blue coat" },
    usage: { totalTokens: 300 },
  });
  const sheet = Uint8Array.of(1);
  const reference = Uint8Array.of(2);
  expect(await reviewCommercialTake(take, sheet, reference)).toEqual({
    defect: "Restore the blue coat",
    reviewTokens: 300,
  });
  expect(sokoBotModelRequest).toHaveBeenLastCalledWith({
    role: "judge",
    model: "google/gemini-3.8-flash",
  });
  expect(generate.mock.lastCall?.[0].maxOutputTokens).toBe(1000);
  expect(generate.mock.lastCall?.[0].messages[0].content).toEqual([
    { type: "text", text: take.prompt },
    { type: "file", data: sheet, mediaType: "image/jpeg" },
    { type: "file", data: reference, mediaType: "image/png" },
  ]);
});

it("truncates long rejection reasons to 170 characters without failing schema validation", async () => {
  const take = nextTake(brief, story, "hero");
  const longReason = `${"A".repeat(168)} ${"B".repeat(90)}`;
  generate.mockResolvedValueOnce({
    output: { accepted: false, reason: longReason },
    usage: { totalTokens: 250 },
  });
  const result = await reviewCommercialTake(take, Uint8Array.of(1));
  expect(result).toEqual({
    defect: `${"A".repeat(168)} B`,
    reviewTokens: 250,
  });
  const outputParser = generate.mock.lastCall?.[0].output;
  const parsed = await outputParser.parseCompleteOutput(
    {
      text: JSON.stringify({
        accepted: false,
        category: "unwanted_text",
        reason: longReason,
      }),
    },
    { response: {}, usage: {}, finishReason: "stop" },
  );
  expect(parsed).toEqual({
    accepted: false,
    category: "unwanted_text",
    reason: longReason,
  });
  await expect(
    outputParser.parseCompleteOutput(
      { text: JSON.stringify({ accepted: false, reason: "A".repeat(501) }) },
      { response: {}, usage: {}, finishReason: "stop" },
    ),
  ).rejects.toThrow();
});

it("asks for repair when cinematography fields exceed storySchema bounds and fits slight overruns cleanly", async () => {
  generate.mockClear();
  const longContinuity = `${"Warm amber dusk light across wet cobblestones. ".repeat(7)}extra words`;
  const longHero = `${"Close shot on damp canvas bag. ".repeat(12)}more`;
  generate
    .mockResolvedValueOnce({
      output: {
        ...story,
        continuity: longContinuity,
        actions: { ...story.actions, hero: longHero },
      },
      usage: { totalTokens: 400 },
    })
    .mockResolvedValueOnce({
      output: {
        ...story,
        continuity: longContinuity,
        actions: { ...story.actions, hero: longHero },
      },
      usage: { totalTokens: 350 },
    })
    .mockResolvedValueOnce({
      output: {
        ...story,
        continuity: longContinuity,
        actions: { ...story.actions, hero: longHero },
      },
      usage: { totalTokens: 300 },
    });

  const result = await directCommercial(brief, brand, ["#112244"]);
  expect(generate).toHaveBeenCalledTimes(3);
  expect(result.story.continuity.length).toBeLessThanOrEqual(280);
  expect(result.story.actions.hero.length).toBeLessThanOrEqual(350);
  expect(result.story.hook).toBe(story.hook);
});

it("uses google/gemini-3.8-flash with low thinking and cmo Gateway purpose when isCmo is true", async () => {
  generate.mockClear();
  vi.mocked(sokoBotModelRequest).mockClear();
  const gateway = {
    inferenceRegion: { scope: "zone" as const, geoRegion: "eu" },
    only: ["vertex"],
  };
  vi.mocked(sokoBotModelRequest).mockReturnValueOnce({
    model: "mock-model" as never,
    maxRetries: 0,
    providerOptions: { gateway },
  });
  generate.mockResolvedValueOnce({
    output: story,
    usage: { totalTokens: 420 },
  });

  await directCommercial(brief, brand, ["#112244"], true);

  expect(sokoBotModelRequest).toHaveBeenCalledWith({
    role: "agent",
    model: "google/gemini-3.8-flash",
    purpose: "cmo",
  });
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({
      providerOptions: {
        gateway,
        google: { thinkingConfig: { thinkingLevel: "low" } },
      },
    }),
  );
});

it("routes CMO take reviews through cmo Gateway purpose and low thinking", async () => {
  generate.mockClear();
  vi.mocked(sokoBotModelRequest).mockClear();
  generate.mockResolvedValueOnce({
    output: { accepted: true, category: "none", reason: "Clean motion." },
    usage: { totalTokens: 120 },
  });

  const take = nextTake(brief, story, "hero");
  const sheet = new Uint8Array([1, 2, 3]);
  const review = await reviewCommercialTake(take, sheet, undefined, {
    isCmo: true,
  });

  expect(review.reviewTokens).toBe(120);
  expect(sokoBotModelRequest).toHaveBeenCalledWith({
    role: "judge",
    model: "google/gemini-3.8-flash",
    purpose: "cmo",
  });
  expect(generate).toHaveBeenCalledWith(
    expect.objectContaining({
      providerOptions: {
        google: { thinkingConfig: { thinkingLevel: "low" } },
      },
    }),
  );
});

it("rethrows Gateway budget errors as AiGatewayBudgetError", async () => {
  generate.mockClear();
  vi.mocked(incrementRedisRateLimit).mockResolvedValueOnce(1);
  expectCoreLog("error", "AI Gateway budget exhausted");
  const gatewayError = Object.assign(
    new Error("Team budget exceeded for test-team"),
    { name: "GatewayInternalServerError" },
  );
  generate.mockRejectedValueOnce(
    new RetryError({
      message: "Model call failed",
      reason: "maxRetriesExceeded",
      errors: [gatewayError],
    }),
  );

  await expect(
    directCommercial(brief, brand, ["#112244"], true),
  ).rejects.toBeInstanceOf(AiGatewayBudgetError);
});
