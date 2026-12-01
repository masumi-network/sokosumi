import { describe, expect, it } from "vitest";
import {
  assertLocalChatGptPlanAllowed,
  chatGptPlanRequestBody,
  createChatGptPlanLanguageModel,
  localChatGptPlanEnabled,
  localChatGptPlanModel,
} from "./local-chatgpt-plan";

describe("local ChatGPT plan", () => {
  it("is off unless the flag is set", () => {
    expect(localChatGptPlanEnabled({})).toBe(false);
    expect(localChatGptPlanEnabled({ SOKO_BOT_LOCAL_CHATGPT_PLAN: "1" })).toBe(
      true,
    );
  });

  it("refuses to run on Vercel or in production", () => {
    expect(() =>
      localChatGptPlanEnabled({
        SOKO_BOT_LOCAL_CHATGPT_PLAN: "1",
        VERCEL: "1",
      }),
    ).toThrow(/local only/);
    expect(() =>
      localChatGptPlanEnabled({
        SOKO_BOT_LOCAL_CHATGPT_PLAN: "true",
        NODE_ENV: "production",
      }),
    ).toThrow(/local only/);
    expect(() =>
      assertLocalChatGptPlanAllowed(
        { VERCEL_ENV: "preview" },
        "SOKO_BOT_JUDGE_RUNNER=chatgpt-plan",
      ),
    ).toThrow(/SOKO_BOT_JUDGE_RUNNER=chatgpt-plan is local only/);
  });

  it("keeps the Gateway for every model when off, while createChatGptPlanLanguageModel wraps an explicit slug", () => {
    expect(localChatGptPlanModel("google/gemini-3.8-flash")).toBeNull();
    expect(localChatGptPlanModel("openai/gpt-6-luna")).toBeNull();
    const wrapped = createChatGptPlanLanguageModel("openai/gpt-6.2-sol");
    expect(wrapped.modelId).toBe("gpt-6.2-sol");
  });

  it("sends a stateless streamed body without refused fields", () => {
    const body = chatGptPlanRequestBody({
      model: "gpt-6-luna",
      store: true,
      max_output_tokens: 4000,
      temperature: 0.2,
      prompt_cache_retention: "24h",
      prompt_cache_options: { ttl: "12h" },
      prompt_cache_key: "cmo-v24:0123456789abcdef",
      reasoning: { summary: "auto" },
      input: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
    });
    expect(body).toEqual({
      model: "gpt-6-luna",
      store: false,
      stream: true,
      reasoning: { summary: "auto" },
      input: [
        { role: "developer", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
    });
  });
});
