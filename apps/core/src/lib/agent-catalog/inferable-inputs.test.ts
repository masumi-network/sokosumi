import type { InputSchemaSchemaType } from "@sokosumi/masumi/schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { askJev, getRedisClient, redis } = vi.hoisted(() => ({
  askJev: vi.fn(),
  getRedisClient: vi.fn(),
  redis: { get: vi.fn(), set: vi.fn() },
}));
vi.mock("@/lib/soko-bot/jev", () => ({ askJev }));
vi.mock("@/lib/redis", () => ({ getRedisClient }));

import { expectCoreLogWhys } from "@/test/core-log";
import {
  getInferableInputIds,
  MIN_INFERABLE_PROBABILITY,
} from "./inferable-inputs";

// The real Knight schema: a file, and a choice the file already answers.
const knight = {
  input_data: [
    {
      id: "file",
      name: "file",
      type: "file",
      data: { description: "Image or Video only", outputFormat: "url" },
    },
    {
      id: "mediaType",
      name: "mediaType",
      type: "option",
      data: {
        values: ["image", "video"],
        description: "Select either Image or Video",
      },
    },
    { id: "topic", name: "Topic", type: "string", data: {} },
  ],
} as unknown as InputSchemaSchemaType;

beforeEach(() => {
  askJev.mockReset();
  redis.get.mockReset().mockResolvedValue(null);
  redis.set.mockReset().mockResolvedValue("OK");
  getRedisClient.mockReset().mockReturnValue(redis);
});

describe("getInferableInputIds", () => {
  it("asks Jev about every input but the file and caches what clears the bar", async () => {
    askJev.mockResolvedValue(
      new Map([
        ["input0", MIN_INFERABLE_PROBABILITY],
        ["input1", 0.2],
      ]),
    );

    expect(await getInferableInputIds("agent-1", knight)).toEqual([
      "mediaType",
    ]);

    const call = askJev.mock.calls[0]?.[0];
    expect(Object.keys(call.questions)).toEqual(["input0", "input1"]);
    expect(
      call.state.inputs.map((input: { name: string }) => input.name),
    ).toEqual(["mediaType", "Topic"]);
    expect(redis.set).toHaveBeenLastCalledWith(
      expect.stringMatching(/^agent-brief:inferable:v1:[0-9a-f]{64}$/),
      JSON.stringify(["mediaType"]),
      "EX",
      expect.any(Number),
    );
  });

  it("answers from the cache without asking Jev", async () => {
    redis.get.mockResolvedValue(JSON.stringify(["mediaType"]));
    expect(await getInferableInputIds("agent-1", knight)).toEqual([
      "mediaType",
    ]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("asks nothing while another request holds the lease", async () => {
    redis.set.mockResolvedValue(null);
    expect(await getInferableInputIds("agent-1", knight)).toEqual([]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("asks nothing without Redis, since nothing could be cached", async () => {
    getRedisClient.mockReturnValue(null);
    expect(await getInferableInputIds("agent-1", knight)).toEqual([]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("lists every input when Jev fails, and caches nothing", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not check which agent inputs a Coworker can infer",
      ["Jev or Redis failed or timed out"],
    );
    askJev.mockRejectedValue(new Error("timeout"));
    expect(await getInferableInputIds("agent-1", knight)).toEqual([]);
    expect(redis.set).toHaveBeenCalledTimes(1);
    expect(redis.set.mock.calls[0]?.[0]).toMatch(/:lease$/);
  });
});
