import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCmoCli } from "../src/cli/run.js";
import { expandFileMentions } from "../src/context/attachments.js";
import { CmoHarness } from "../src/harness/engine.js";

const PROJECT_ID = "019a0000-0000-7000-8000-000000000001";

function mcpOk(id: number, structuredContent: unknown) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        structuredContent,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("expandFileMentions", () => {
  let workDir = "";

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "cmo-cli-ctx-"));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("reads local text files referenced with @file.md and blocks parent traversal", async () => {
    await writeFile(
      join(workDir, "brief.md"),
      "# Launch\nShip v2.4 on Tuesday.\n",
    );

    const expanded = await expandFileMentions(
      "Draft LinkedIn posts from @brief.md and ignore @../secret.txt",
      workDir,
    );

    expect(expanded.attachments).toHaveLength(1);
    expect(expanded.attachments[0]?.relativePath).toBe("brief.md");
    expect(expanded.prompt).toContain("Ship v2.4 on Tuesday.");
    expect(expanded.warnings.some((w) => w.includes("secret.txt"))).toBe(true);
  });
});

describe("CmoHarness & CLI runner", () => {
  let workDir = "";
  let configPath = "";

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "cmo-cli-run-"));
    configPath = join(workDir, "config.json");
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("runs a full conversational turn with @file attachment, cuso_chat_send, cuso_wait, and cuso_chat_history", async () => {
    await writeFile(join(workDir, "release.md"), "New pricing page is live!");
    const calls: Array<{
      method: string;
      name?: string;
      args?: Record<string, unknown>;
    }> = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      calls.push({
        method: body.method,
        name: body.params?.name,
        args: body.params?.arguments,
      });

      if (body.params?.name === "cuso_list") {
        return mcpOk(body.id, {
          cusos: [
            {
              projectId: PROJECT_ID,
              businessName: "Acme AI",
              websiteUrl: "https://acme.example",
            },
          ],
        });
      }
      if (body.params?.name === "cuso_chat_send") {
        return mcpOk(body.id, {
          messageId: "msg-1",
          mentionId: "men-1",
          createdAt: "2026-12-03T18:00:00.000Z",
        });
      }
      if (body.params?.name === "cuso_wait") {
        return mcpOk(body.id, { done: true, timedOut: false });
      }
      if (body.params?.name === "cuso_chat_history") {
        return mcpOk(body.id, {
          messages: [
            {
              id: "msg-2",
              senderRole: "cuso",
              senderName: "Cuso",
              content:
                "Done! Drafted 3 LinkedIn posts announcing your new pricing page.",
              createdAt: "2026-12-03T18:00:05.000Z",
            },
          ],
        });
      }
      throw new Error(`Unexpected call: ${JSON.stringify(body)}`);
    });

    const harness = await CmoHarness.create({
      token: "cmo_agent_test",
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await harness.executeInput(
      "Draft LinkedIn launch posts based on @release.md",
    );

    expect(result.kind).toBe("cuso");
    expect(result.text).toContain("Drafted 3 LinkedIn posts");
    expect(result.attachments).toEqual(["release.md"]);
    const sendCall = calls.find((c) => c.name === "cuso_chat_send");
    expect(String(sendCall?.args?.message)).toContain(
      "New pricing page is live!",
    );
  });

  it("supports headless CLI commands (`plans --json`, `login --token`, `status`, `-p`)", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        method: string;
        params?: { name?: string };
      };
      if (body.params?.name === "cuso_plans") {
        return mcpOk(body.id, {
          plans: [
            {
              name: "Starter",
              priceUsd: 200,
              interval: "month",
              monthlyCredits: 10000,
            },
          ],
        });
      }
      if (body.params?.name === "cuso_list") {
        return mcpOk(body.id, {
          cusos: [{ projectId: PROJECT_ID, businessName: "Acme AI" }],
        });
      }
      if (body.params?.name === "cuso_get_status") {
        return mcpOk(body.id, {
          businessName: "Acme AI",
          stage: "running",
          subscriptionActive: true,
        });
      }
      throw new Error(`Unexpected call: ${JSON.stringify(body)}`);
    });

    const out: string[] = [];
    const err: string[] = [];
    const io = {
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => err.push(s),
      isTTY: false,
    };

    const code1 = await runCmoCli({
      argv: ["plans", "--json"],
      io,
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(code1).toBe(0);
    expect(JSON.parse(out.pop()!)).toEqual({
      plans: [
        {
          name: "Starter",
          priceUsd: 200,
          interval: "month",
          monthlyCredits: 10000,
        },
      ],
    });

    const code2 = await runCmoCli({
      argv: ["login", "--token", "cmo_agent_123"],
      io,
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(code2).toBe(0);
    expect(out.pop()).toContain("Acme AI");

    const code3 = await runCmoCli({
      argv: ["status"],
      io,
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(code3).toBe(0);
    expect(out.pop()).toContain("Brand:    Acme AI");
    expect(err).toEqual([]);
  });
});
