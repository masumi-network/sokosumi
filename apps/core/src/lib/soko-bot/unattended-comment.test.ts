import { beforeEach, describe, expect, it, vi } from "vitest";

const { askJevMock } = vi.hoisted(() => ({ askJevMock: vi.fn() }));
vi.mock("./jev", () => ({ askJev: askJevMock }));

import { expectCoreLogWhys } from "@/test/core-log";
import { unattendedChaseRefusal } from "./unattended-comment";

const event = { source: "EVENT", chainDepth: 0 };
const chase =
  "Please confirm whether implementation has started and share the next milestone.";

describe("unattendedChaseRefusal", () => {
  beforeEach(() => vi.clearAllMocks());

  it("holds back a progress request in a turn nobody asked for", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.93]]));
    await expect(
      unattendedChaseRefusal({ turn: event, comment: chase, shared: false }),
    ).resolves.toMatch(/tell your owner what changed/);
  });

  it("posts a comment that brings the Task something", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.12]]));
    await expect(
      unattendedChaseRefusal({
        turn: event,
        comment: "The Base RPC key is in the shared vault under x402.",
        shared: false,
      }),
    ).resolves.toBeNull();
  });

  it("leaves the owner's own chat requests alone without asking Jev", async () => {
    await expect(
      unattendedChaseRefusal({
        turn: { source: "CHAT", chainDepth: 0 },
        comment: chase,
        shared: false,
      }),
    ).resolves.toBeNull();
    expect(askJevMock).not.toHaveBeenCalled();
  });

  it("lets the comment through when the check fails", async () => {
    expectCoreLogWhys(
      "warn",
      "Could not check whether a Soko Bot comment chases people",
      ["Jev, the judging model, failed or timed out"],
    );
    askJevMock.mockRejectedValue(new Error("timeout"));
    await expect(
      unattendedChaseRefusal({ turn: event, comment: chase, shared: false }),
    ).resolves.toBeNull();
  });

  it("on a Task its Coworker set FAILED, quotes their reason and points at the next moves", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
    const refusal = await unattendedChaseRefusal({
      turn: event,
      comment: "Please resume this same task when available.",
      shared: false,
      coworkerFailure: async () => ({
        reason: "I'm at capacity until Monday.\n\nPlease re-assign.",
      }),
    });
    expect(refusal).toMatch(
      /Coworker set it FAILED, saying: "I'm at capacity until Monday\. Please re-assign\."/,
    );
    expect(refusal).toMatch(/information you hold would fix/);
    expect(refusal).toMatch(/another Coworker \(find_coworkers\)/);
    expect(refusal).toMatch(/create_schedule with runAt/);
    expect(refusal).not.toMatch(/status update|turned down/);
  });

  it("never calls a processing failure a refusal: the reason decides", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
    const refusal = await unattendedChaseRefusal({
      turn: event,
      comment: "Please try again.",
      shared: false,
      coworkerFailure: async () => ({
        reason: "The input format was invalid.",
      }),
    });
    expect(refusal).toMatch(/saying: "The input format was invalid\."/);
    expect(refusal).not.toMatch(/turned down|declined it/);
  });

  it("replaces embedded double quotes and caps long Coworker failure reasons at 200 chars", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
    const refusal = await unattendedChaseRefusal({
      turn: event,
      comment: "Please resume.",
      shared: false,
      coworkerFailure: async () => ({
        reason: `Need "clean" input.\n${"x".repeat(250)}`,
      }),
    });
    const match = refusal?.match(/saying: "([^"]*)"/);
    expect(match?.[1]).toBeDefined();
    expect(match?.[1]).toContain("Need 'clean' input.");
    expect(match?.[1]).not.toContain('"');
    expect(match?.[1].length).toBe(200);
  });

  it("keeps the chase refusal when no Coworker set the Task FAILED", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
    await expect(
      unattendedChaseRefusal({
        turn: event,
        comment: chase,
        shared: false,
        coworkerFailure: async () => null,
      }),
    ).resolves.toMatch(/chases people for a status update/);
  });

  it("reads the Coworker's failure only when it holds a comment back", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.1]]));
    const coworkerFailure = vi.fn(async () => ({ reason: "busy" }));
    await expect(
      unattendedChaseRefusal({
        turn: event,
        comment: "The key is in the vault.",
        shared: false,
        coworkerFailure,
      }),
    ).resolves.toBeNull();
    expect(coworkerFailure).not.toHaveBeenCalled();
  });

  it("points a shared bot at its room", async () => {
    askJevMock.mockResolvedValue(new Map([["chases", 0.9]]));
    await expect(
      unattendedChaseRefusal({ turn: event, comment: chase, shared: true }),
    ).resolves.toMatch(/the team in your shared room/);
  });
});
