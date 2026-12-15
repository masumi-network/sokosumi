import { beforeEach, describe, expect, it, vi } from "vitest";

import { createRegistryClient } from "./masumi-registry.client.js";

const getPaymentInformationMock = vi.fn();
const postRegistryDiffMock = vi.fn();
const postRegistryEntryMock = vi.fn();

vi.mock("./openapi/generated/registry/index.js", () => ({
  getPaymentInformation: (...args: unknown[]) =>
    getPaymentInformationMock(...args),
  postRegistryDiff: (...args: unknown[]) => postRegistryDiffMock(...args),
  postRegistryEntry: (...args: unknown[]) => postRegistryEntryMock(...args),
}));

describe("createRegistryClient.getAgentsDiff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postRegistryDiffMock.mockResolvedValue({
      data: {
        data: {
          entries: [],
        },
      },
      error: undefined,
      response: {
        status: 200,
      },
    });
  });

  it("forwards abort signal to registry diff request", async () => {
    const registry = createRegistryClient(
      "Preprod",
      "https://registry.example.com",
      "api-key",
    );
    const abortSignal = AbortSignal.timeout(1000);

    const result = await registry.getAgentsDiff(
      new Date("2026-02-25T00:00:00.000Z"),
      null,
      20,
      {
        signal: abortSignal,
      },
    );

    expect(result.isOk()).toBe(true);
    expect(postRegistryDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: abortSignal,
        body: expect.objectContaining({
          cursorId: undefined,
          limit: 20,
          network: "Preprod",
        }),
      }),
    );
  });

  it("caps a registry error body instead of returning it whole", async () => {
    // A proxy answering for the registry decides this length. The string is
    // logged by `agent-sync.service.ts`, so an uncapped one lands on stdout.
    postRegistryDiffMock.mockResolvedValue({
      data: undefined,
      error: "E".repeat(20_000),
      response: { status: 502 },
    });
    const registry = createRegistryClient(
      "Preprod",
      "https://registry.example.com",
      "api-key",
    );

    const result = await registry.getAgentsDiff(
      new Date("2026-02-25T00:00:00.000Z"),
      null,
      20,
    );

    expect(result.isErr()).toBe(true);
    const message = result._unsafeUnwrapErr();
    expect(message.length).toBeLessThanOrEqual(300);
    expect(message).toContain("truncated from");
  });

  it("caps an envelope-shaped error message too", async () => {
    // The far side picks the SHAPE of its body as well as its length. An
    // error wearing the registry's own `{ error: { message } }` envelope
    // bypasses a cap that only guards the fallback dump.
    postRegistryDiffMock.mockResolvedValue({
      data: undefined,
      error: { error: { message: "E".repeat(20_000) } },
      response: { status: 502 },
    });
    const registry = createRegistryClient(
      "Preprod",
      "https://registry.example.com",
      "api-key",
    );

    const result = await registry.getAgentsDiff(
      new Date("2026-02-25T00:00:00.000Z"),
      null,
      20,
    );

    expect(result.isErr()).toBe(true);
    const message = result._unsafeUnwrapErr();
    expect(message.length).toBeLessThanOrEqual(300);
    expect(message).toContain("truncated from");
  });

  it("returns the registry's own error message when it sends one", async () => {
    postRegistryDiffMock.mockResolvedValue({
      data: undefined,
      error: { error: { message: "cursor expired" } },
      response: { status: 400 },
    });
    const registry = createRegistryClient(
      "Preprod",
      "https://registry.example.com",
      "api-key",
    );

    const result = await registry.getAgentsDiff(
      new Date("2026-02-25T00:00:00.000Z"),
      null,
      20,
    );

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr()).toBe("cursor expired");
  });

  it("remains backward compatible when no options are provided", async () => {
    const registry = createRegistryClient(
      "Mainnet",
      "https://registry.example.com",
      "api-key",
    );

    const result = await registry.getAgentsDiff(
      new Date("2026-02-25T00:00:00.000Z"),
      "cursor-1",
      10,
    );

    expect(result.isOk()).toBe(true);
    expect(postRegistryDiffMock).toHaveBeenCalledWith(
      expect.objectContaining({
        signal: undefined,
        body: expect.objectContaining({
          cursorId: "cursor-1",
          limit: 10,
          network: "Mainnet",
        }),
      }),
    );
  });
});

describe("createRegistryClient.listEntries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postRegistryEntryMock.mockResolvedValue({
      data: { data: { entries: [] } },
      error: undefined,
      response: { status: 200 },
    });
  });

  it("omits the filter when no status is given; the registry then returns only Online entries", async () => {
    const registry = createRegistryClient(
      "Mainnet",
      "https://registry.example.com",
      "api-key",
    );

    await registry.listEntries({ limit: 22 });

    expect(postRegistryEntryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          network: "Mainnet",
          limit: 22,
          cursorId: undefined,
          filter: undefined,
        },
      }),
    );
  });

  it("forwards a status filter and cursor", async () => {
    const registry = createRegistryClient(
      "Mainnet",
      "https://registry.example.com",
      "api-key",
    );

    await registry.listEntries({
      cursorId: "entry_1",
      limit: 5,
      status: ["Deregistered"],
    });

    expect(postRegistryEntryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          cursorId: "entry_1",
          filter: { status: ["Deregistered"] },
        }),
      }),
    );
  });
});

describe("createRegistryClient.getPaymentInformation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPaymentInformationMock.mockResolvedValue({
      data: {
        status: "success",
        data: {
          agentIdentifier: "a".repeat(64),
          sellerWallet: {
            address: "addr_test1seller",
            vkey: "b".repeat(56),
          },
        },
      },
      error: undefined,
      response: { status: 200 },
    });
  });

  it("queries GET /payment-information/ with agentIdentifier and forwards abort signal", async () => {
    const registry = createRegistryClient(
      "Preprod",
      "https://registry.example.com",
      "api-key",
    );
    const abortSignal = AbortSignal.timeout(10_000);
    const agentIdentifier = "a".repeat(64);

    const result = await registry.getPaymentInformation(agentIdentifier, {
      signal: abortSignal,
    });

    expect(result.isOk()).toBe(true);
    expect(result._unsafeUnwrap().sellerWallet).toEqual({
      address: "addr_test1seller",
      vkey: "b".repeat(56),
    });
    expect(getPaymentInformationMock).toHaveBeenCalledWith(
      expect.objectContaining({
        query: { agentIdentifier },
        signal: abortSignal,
      }),
    );
  });

  it("returns a capped error when the registry responds with an error", async () => {
    getPaymentInformationMock.mockResolvedValue({
      data: undefined,
      error: { error: { message: "E".repeat(20_000) } },
      response: { status: 502 },
    });
    const registry = createRegistryClient(
      "Mainnet",
      "https://registry.example.com",
      "secret-api-key",
    );

    const result = await registry.getPaymentInformation("a".repeat(64));

    expect(result.isErr()).toBe(true);
    const message = result._unsafeUnwrapErr();
    expect(message.length).toBeLessThanOrEqual(300);
    expect(message).toContain("truncated from");
  });

  it("returns Unknown error when the registry returns a non-200 status without error payload", async () => {
    getPaymentInformationMock.mockResolvedValue({
      data: undefined,
      error: undefined,
      response: { status: 404 },
    });
    const registry = createRegistryClient(
      "Mainnet",
      "https://registry.example.com",
      "api-key",
    );

    const result = await registry.getPaymentInformation("a".repeat(64));

    expect(result.isErr()).toBe(true);
    expect(result._unsafeUnwrapErr()).toBe("Unknown error");
  });
});
