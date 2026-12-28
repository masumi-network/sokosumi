import { beforeEach, describe, expect, it, vi } from "vitest";

const { recordAction, recordResult, fetchPage, searchExa, recordModelCall } =
  vi.hoisted(() => ({
    recordAction: vi.fn(),
    recordResult: vi.fn(),
    fetchPage: vi.fn(),
    searchExa: vi.fn(),
    recordModelCall: vi.fn(),
  }));

vi.mock("@/services/soko-bot-sandbox-turn.service", () => ({
  recordSandboxAction: recordAction,
  recordSandboxActionResult: recordResult,
}));
vi.mock("@/soko-bot-runner/local-tools", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/soko-bot-runner/local-tools")>()),
  fetchWebPage: fetchPage,
}));
vi.mock("./exa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./exa")>()),
  searchExa,
}));
vi.mock("./model-calls", () => ({ recordModelCall }));
const { turnFindUnique, isEvalWorkspace } = vi.hoisted(() => ({
  turnFindUnique: vi.fn(),
  isEvalWorkspace: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { sokoBotTurn: { findUnique: turnFindUnique } },
}));
vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalWorkspaceNow: isEvalWorkspace,
}));
vi.mock("./turn-loop", () => ({
  RuntimeEventLog: class {
    append = vi.fn();
  },
  runtimeEvent: (type: string, data: unknown) => ({ type, data }),
}));

const { fallbackNote } = vi.hoisted(() => ({ fallbackNote: vi.fn() }));
vi.mock("@/services/soko-bot-runtime/x402-lookup-first", () => ({
  x402EnrichNote: async () => null,
  x402FallbackNote: fallbackNote,
}));

import { runCoreWebTool } from "./core-web-tools";
import { ExaUnavailableError } from "./exa";

const base = {
  sessionId: "sess-1",
  turnId: "turn-1",
  toolCallId: "call-1",
};

describe("runCoreWebTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recordAction.mockResolvedValue(undefined);
    recordResult.mockResolvedValue(undefined);
    turnFindUnique.mockResolvedValue({ workspaceId: "ws-1" });
    isEvalWorkspace.mockResolvedValue(false);
    fallbackNote.mockImplementation(
      async (_turnId: string, failure: string) => `${failure} Pay via x402.`,
    );
  });

  describe("after a failed read on a turn that can pay", () => {
    it("adds the x402 note to a blocked page and to an empty search", async () => {
      fetchPage.mockResolvedValue({
        url: "https://linkedin.com/in/x",
        status: 403,
        contentType: "text/html",
        text: "",
      });
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_fetch",
          toolInput: { url: "https://linkedin.com/in/x" },
        }),
      ).resolves.toMatchObject({
        status: 403,
        x402: "The page did not load (status 403). Pay via x402.",
      });
      searchExa.mockResolvedValue({ results: [], costUsd: 0 });
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_search",
          toolInput: { query: "Francis Luz" },
        }),
      ).resolves.toMatchObject({
        x402: "The search found nothing. Pay via x402.",
      });
    });

    it("leaves a loaded page alone", async () => {
      fetchPage.mockResolvedValue({
        url: "https://a.io",
        status: 200,
        contentType: "text/html",
        text: "hello",
      });
      const output = await runCoreWebTool({
        ...base,
        capability: "web_fetch",
        toolInput: { url: "https://a.io" },
      });
      expect(output).not.toHaveProperty("x402");
      expect(fallbackNote).not.toHaveBeenCalled();
    });

    it("appends the note to a timeout but never wraps a turn abort", async () => {
      fetchPage.mockRejectedValueOnce(
        new DOMException("The operation timed out.", "TimeoutError"),
      );
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_fetch",
          toolInput: { url: "https://slow.io" },
        }),
      ).rejects.toThrow("The operation timed out. Pay via x402.");
      const abort = new DOMException("aborted", "AbortError");
      fetchPage.mockRejectedValueOnce(abort);
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_fetch",
          toolInput: { url: "https://slow.io" },
        }),
      ).rejects.toBe(abort);
      // A bad URL is fixed for free: no paid fallback.
      const invalid = new Error("Only http and https URLs can be fetched");
      fetchPage.mockRejectedValueOnce(invalid);
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_fetch",
          toolInput: { url: "ftp://a.io" },
        }),
      ).rejects.toBe(invalid);
    });
  });

  describe("in an eval lane", () => {
    beforeEach(() => isEvalWorkspace.mockResolvedValue(true));

    it("fetches from the eval world's fixed pages, never the network", async () => {
      const output = await runCoreWebTool({
        ...base,
        capability: "web_fetch",
        toolInput: { url: "https://sokosumi.com/" },
      });
      expect(fetchPage).not.toHaveBeenCalled();
      expect(output).toMatchObject({
        url: "https://www.sokosumi.com",
        status: 200,
        text: expect.stringContaining("Soko Bot"),
      });
      expect(recordResult).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          status: "completed",
          sources: ["https://www.sokosumi.com"],
        }),
      );
    });

    it("records truncated: true when maxChars clips an eval-world fixture page", async () => {
      const output = await runCoreWebTool({
        ...base,
        capability: "web_fetch",
        toolCallId: "call-eval-clip",
        toolInput: { url: "https://www.sokosumi.com", maxChars: 500 },
      });
      expect(fetchPage).not.toHaveBeenCalled();
      expect(output).toMatchObject({
        url: "https://www.sokosumi.com",
        status: 200,
        truncated: true,
      });
      expect((output as { text: string }).text).toHaveLength(500);
      expect(recordResult).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          toolCallId: "call-eval-clip",
          status: "completed",
          truncated: true,
        }),
      );
    });

    it("answers an unknown page with a 404, not a real request", async () => {
      await expect(
        runCoreWebTool({
          ...base,
          capability: "web_fetch",
          toolInput: { url: "https://example.org/anything" },
        }),
      ).resolves.toMatchObject({ status: 404 });
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it("searches inside the eval world, so the search runs with the lane mark", async () => {
      searchExa.mockImplementation(async () => {
        const { evalWorldWorkspace } = await import(
          "@/lib/evals/eval-world-context"
        );
        return { results: [], costUsd: 0, lane: evalWorldWorkspace() };
      });
      await runCoreWebTool({
        ...base,
        capability: "web_search",
        toolInput: { query: "pricing" },
      });
      expect(await searchExa.mock.results[0]?.value).toMatchObject({
        lane: "ws-1",
      });
    });
  });

  it("records a fetch like the sandbox does, with the page as a source", async () => {
    fetchPage.mockResolvedValue({
      url: "https://acme.io/",
      status: 200,
      contentType: "text/html",
      text: "Acme sells rockets.",
    });
    const output = await runCoreWebTool({
      ...base,
      capability: "web_fetch",
      toolInput: { url: "https://acme.io" },
    });
    expect(output).toMatchObject({ text: "Acme sells rockets." });
    // The same audit row and web taint as a sandbox read.
    expect(recordAction).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: "turn-1", sessionId: "sess-1" }),
      expect.objectContaining({ name: "web_fetch", toolCallId: "call-1" }),
    );
    expect(recordResult).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: "completed",
        sources: ["https://acme.io/"],
      }),
    );

    // Oversized (>8,000 chars) or reader-clipped web_fetch marks truncated: true.
    fetchPage.mockResolvedValueOnce({
      url: "https://acme.io/pricing",
      status: 200,
      contentType: "text/html",
      text: `${"Enterprise pricing details. ".repeat(350)} Wholesale: $19.`,
    });
    await runCoreWebTool({
      ...base,
      capability: "web_fetch",
      toolCallId: "call-big",
      toolInput: { url: "https://acme.io/pricing" },
    });
    expect(recordResult).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        toolCallId: "call-big",
        status: "completed",
        truncated: true,
      }),
    );
  });

  it("reports a failed fetch and rethrows it to the model", async () => {
    fetchPage.mockRejectedValue(new Error("timeout"));
    await expect(
      runCoreWebTool({
        ...base,
        capability: "web_fetch",
        toolInput: { url: "https://acme.io" },
      }),
    ).rejects.toThrow("timeout");
    expect(recordResult).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "failed" }),
    );
  });

  it("searches straight against Exa, cites its pages and records the cost as search", async () => {
    searchExa.mockResolvedValue({
      results: [
        { title: "Acme", url: "https://acme.io/", passages: ["Rockets."] },
      ],
      costUsd: 0.005,
    });
    const output = await runCoreWebTool({
      ...base,
      capability: "web_search",
      toolInput: { query: "acme rockets" },
    });
    expect(searchExa).toHaveBeenCalledWith({
      query: "acme rockets",
      numResults: 5,
    });
    expect(output).toMatchObject({ query: "acme rockets" });
    expect(recordResult).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        status: "completed",
        sources: ["https://acme.io/"],
      }),
    );
    expect(recordModelCall).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: "turn-1",
        role: "search",
        label: "web_search",
        costUsd: 0.005,
      }),
    );
  });

  it("tells the model what to do when search is down", async () => {
    searchExa.mockRejectedValue(new ExaUnavailableError("no key"));
    await expect(
      runCoreWebTool({
        ...base,
        capability: "web_search",
        toolInput: { query: "acme" },
      }),
    ).rejects.toThrow("use web_fetch");
  });
});
