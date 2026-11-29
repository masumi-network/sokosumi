import { afterEach, describe, expect, it, vi } from "vitest";
import { evalAblyStandInOn } from "./ably-stand-in";

describe("the local eval Ably stand-in", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("is on only when asked for, and never on Vercel or in production", () => {
    expect(evalAblyStandInOn({})).toBe(false);
    expect(evalAblyStandInOn({ EVAL_ABLY_STAND_IN: "1" })).toBe(true);
    expect(evalAblyStandInOn({ EVAL_ABLY_STAND_IN: "1", VERCEL: "1" })).toBe(
      false,
    );
    expect(
      evalAblyStandInOn({ EVAL_ABLY_STAND_IN: "1", NODE_ENV: "production" }),
    ).toBe(false);
  });

  it("takes Core's publishes in place of the real Ably app", async () => {
    vi.stubEnv("EVAL_ABLY_STAND_IN", "1");
    vi.resetModules();
    // The same module instance the fresh client uses.
    const { evalAblyPublishes } = await import("./ably-stand-in");
    const { getRestClient, getSubscribeRestClient } = await import(
      "@/lib/ably/client"
    );
    const before = evalAblyPublishes();
    const client = getRestClient();
    await client.channels.get("chat_room:one").publish("message", {});
    await client.batchPublish({
      channels: ["a", "b"],
      messages: [{ name: "x" }],
    } as never);
    const status = await getSubscribeRestClient()
      .channels.get("user:one")
      .status();
    expect(status.status.occupancy.metrics.presenceMembers).toBe(0);
    expect(evalAblyPublishes() - before).toBe(3);
  });
});
