import { beforeEach, describe, expect, it, vi } from "vitest";

const allowed = vi.hoisted(() => ({ ids: [] as string[] }));
const evalLanes = vi.hoisted(() => new Set<string>());

vi.mock("@/config/env", () => ({
  getEnv: () => ({ SOKO_BOT_X402_WORKSPACE_IDS: allowed.ids }),
}));
vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalWorkspace: async (id: string) => evalLanes.has(id),
}));

const { x402EnabledFor } = await import("./bot-x402");

describe("x402EnabledFor", () => {
  beforeEach(() => {
    allowed.ids = [];
    evalLanes.clear();
  });

  it("is off for every workspace by default", async () => {
    expect(await x402EnabledFor("w1")).toBe(false);
  });

  it("is on only for listed workspaces", async () => {
    allowed.ids = ["w1"];
    expect(await x402EnabledFor("w1")).toBe(true);
    expect(await x402EnabledFor("w2")).toBe(false);
  });

  it("is on for every workspace but the eval lanes with *", async () => {
    allowed.ids = ["*"];
    evalLanes.add("lane");
    expect(await x402EnabledFor("w1")).toBe(true);
    expect(await x402EnabledFor("lane")).toBe(false);
  });
});
