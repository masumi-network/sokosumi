import type { InputSchemaSchemaType } from "@sokosumi/masumi/schemas";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { askJev, getRedisClient, redis, stored } = vi.hoisted(() => ({
  askJev: vi.fn(),
  getRedisClient: vi.fn(),
  redis: { set: vi.fn(), del: vi.fn() },
  stored: { findUnique: vi.fn(), upsert: vi.fn() },
}));
vi.mock("@/lib/soko-bot/jev", () => ({ askJev }));
vi.mock("@/lib/redis", () => ({ getRedisClient }));
vi.mock("@/lib/db/prisma", () => ({
  default: { agentInputInference: stored },
}));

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
  redis.set.mockReset().mockResolvedValue("OK");
  redis.del.mockReset().mockResolvedValue(1);
  stored.findUnique.mockReset().mockResolvedValue(null);
  stored.upsert.mockReset().mockResolvedValue({});
  getRedisClient.mockReset().mockReturnValue(redis);
});

describe("getInferableInputIds", () => {
  it("asks Jev about every input but the file and stores what clears the bar", async () => {
    askJev.mockResolvedValue(
      new Map([
        ["input0", MIN_INFERABLE_PROBABILITY],
        ["input1", 0.2],
      ]),
    );

    expect(await getInferableInputIds("knight", knight)).toEqual(["mediaType"]);

    const call = askJev.mock.calls[0]?.[0];
    expect(Object.keys(call.questions)).toEqual(["input0", "input1"]);
    expect(
      call.state.inputs.map((input: { name: string }) => input.name),
    ).toEqual(["mediaType", "Topic"]);
    expect(stored.upsert).toHaveBeenCalledWith({
      where: { schemaHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      create: {
        schemaHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        inferableInputIds: ["input0"],
      },
      update: {},
    });
  });

  it("answers from Postgres without asking Jev, even without Redis", async () => {
    getRedisClient.mockReturnValue(null);
    stored.findUnique.mockResolvedValue({ inferableInputIds: ["input0"] });
    expect(await getInferableInputIds("knight", knight)).toEqual(["mediaType"]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("maps a stored answer to this schema's ids, not the first asker's", async () => {
    const renamed = JSON.parse(
      JSON.stringify(knight).replace('"id":"mediaType"', '"id":"kind"'),
    ) as InputSchemaSchemaType;
    stored.findUnique.mockResolvedValue({ inferableInputIds: ["input0"] });
    expect(await getInferableInputIds("knight", renamed)).toEqual(["kind"]);
  });

  it("asks nothing while another request holds the lease", async () => {
    redis.set.mockResolvedValue(null);
    expect(await getInferableInputIds("knight", knight)).toEqual([]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("asks once per agent per hour, however often its schema changes", async () => {
    redis.set.mockImplementation(async (key: string) =>
      key.includes("inferable-agent-lease") ? null : "OK",
    );
    expect(await getInferableInputIds("knight", knight)).toEqual([]);
    expect(askJev).not.toHaveBeenCalled();
    expect(redis.del).toHaveBeenCalledWith(
      expect.stringMatching(/^agent-brief:inferable-lease:[0-9a-f]{64}$/),
    );
  });

  it("keeps an answer with a missing input for this request only", async () => {
    askJev.mockResolvedValue(new Map([["input0", 0.9]]));
    expect(await getInferableInputIds("knight", knight)).toEqual(["mediaType"]);
    expect(stored.upsert).not.toHaveBeenCalled();
  });

  it("asks nothing without Redis, since nothing would hold the lease", async () => {
    getRedisClient.mockReturnValue(null);
    expect(await getInferableInputIds("knight", knight)).toEqual([]);
    expect(askJev).not.toHaveBeenCalled();
  });

  it("lists every input when Jev fails, and stores nothing", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not check which agent inputs a Coworker can infer",
      ["Jev, Redis or Postgres failed or timed out"],
    );
    askJev.mockRejectedValue(new Error("timeout"));
    expect(await getInferableInputIds("knight", knight)).toEqual([]);
    expect(stored.upsert).not.toHaveBeenCalled();
  });
});
