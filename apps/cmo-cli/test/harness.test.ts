import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCmoCli } from "../src/cli/run.js";
import { expandFileMentions } from "../src/context/attachments.js";
import { CmoHarness, redactInput } from "../src/harness/engine.js";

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

  it("opens browser registration with prompt=create and completes terminal OAuth on `cmo register` and `/register <url>`", async () => {
    const openedUrls: string[] = [];
    const registerArgs: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (rawUrl: string, init?: RequestInit) => {
      const url = String(rawUrl);
      if (url === "https://mcp.cmo.xyz/.well-known/oauth-protected-resource") {
        return new Response(
          JSON.stringify({
            resource: "https://mcp.cmo.xyz",
            authorization_servers: ["https://api.sokosumi.com/auth/cmo"],
            scopes_supported: ["cmo:mcp", "offline_access"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (
        url ===
        "https://api.sokosumi.com/.well-known/oauth-authorization-server/auth/cmo"
      ) {
        return new Response(
          JSON.stringify({
            authorization_endpoint:
              "https://api.sokosumi.com/auth/cmo/oauth2/authorize",
            token_endpoint: "https://api.sokosumi.com/auth/cmo/oauth2/token",
            registration_endpoint:
              "https://api.sokosumi.com/auth/cmo/oauth2/register",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://api.sokosumi.com/auth/cmo/oauth2/register") {
        return new Response(JSON.stringify({ client_id: "dyn-cli-1" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://api.sokosumi.com/auth/cmo/oauth2/token") {
        return new Response(
          JSON.stringify({
            access_token: "oauth-tok-registered",
            refresh_token: "oauth-refresh-1",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "https://mcp.cmo.xyz") {
        const authHeader = new Headers(init?.headers).get("Authorization");
        if (!authHeader) {
          return new Response("Unauthorized", {
            status: 401,
            headers: {
              "WWW-Authenticate":
                'Bearer resource_metadata="https://mcp.cmo.xyz/.well-known/oauth-protected-resource", scope="cmo:mcp"',
            },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id: number;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (body.params?.name === "cuso_list") {
          return mcpOk(body.id, { cusos: [] });
        }
        if (body.params?.name === "cuso_register") {
          registerArgs.push(body.params.arguments ?? {});
          return mcpOk(body.id, {
            projectId: PROJECT_ID,
            businessName: "Acme",
            status: "started",
          });
        }
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const simulateBrowserCallback = (authUrlStr: string) => {
      openedUrls.push(authUrlStr);
      const parsed = new URL(authUrlStr);
      const redirectUri = parsed.searchParams.get("redirect_uri")!;
      const state = parsed.searchParams.get("state")!;
      void globalThis.fetch(`${redirectUri}?code=code-123&state=${state}`);
    };

    const out: string[] = [];
    const err: string[] = [];
    const code = await runCmoCli({
      argv: ["register", "--mcp-url", "https://mcp.cmo.xyz"],
      io: {
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
        isTTY: false,
      },
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
      openUrl: simulateBrowserCallback,
    });

    expect(code).toBe(0);
    expect(openedUrls).toHaveLength(1);
    const authUrl = new URL(openedUrls[0]!);
    expect(authUrl.origin + authUrl.pathname).toBe(
      "https://api.sokosumi.com/auth/cmo/oauth2/authorize",
    );
    expect(authUrl.searchParams.get("prompt")).toBe("create");
    expect(authUrl.searchParams.get("scope")).toBe("cmo:mcp offline_access");
    expect(out.join("\n")).toContain("Account connected to CMO.XYZ!");

    // Signed-out `/register <website> [name]` registers via OAuth first, then calls cuso_register
    const freshConfigPath = join(workDir, "fresh-config.json");
    const harness = await CmoHarness.create({
      mcpUrl: "https://mcp.cmo.xyz",
      cwd: workDir,
      configStore: { configPath: freshConfigPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const res = await harness.executeInput(
      "/register https://acme.example Acme",
      {
        openUrl: simulateBrowserCallback,
      },
    );
    expect(openedUrls).toHaveLength(2);
    expect(new URL(openedUrls[1]!).searchParams.get("prompt")).toBe("create");
    expect(res.toolName).toBe("cuso_register");
    expect(registerArgs).toEqual([
      { websiteUrl: "https://acme.example", businessName: "Acme" },
    ]);
  });

  it("supports /connect, /approve, and /subscribe slash commands and CLI subcommands with browser URL opening and --no-open", async () => {
    let approvalByEmail = false;
    const openedUrls: string[] = [];
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> =
      [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
      toolCalls.push({ name, args });

      if (name === "cuso_list") {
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
      if (name === "cuso_connect_channel") {
        return mcpOk(body.id, {
          projectId: PROJECT_ID,
          provider: args.provider,
          connectUrl: `https://api.sokosumi.com/oauth/${String(args.provider)}`,
        });
      }
      if (name === "cuso_get_status" && args.section === "strategy") {
        return mcpOk(body.id, {
          strategy: {
            id: "019a0000-0000-7000-8000-000000000099",
            approvedAt: null,
          },
        });
      }
      if (name === "cuso_strategy_approve") {
        if (approvalByEmail) {
          return mcpOk(body.id, {
            status: "approval_required",
            strategyId: args.strategyId,
            expiresAt: "2026-12-29T12:15:00.000Z",
          });
        }
        return mcpOk(body.id, {
          status: "approved",
          strategyId: args.strategyId,
          nextAction: "Strategy approved. Production starts automatically.",
        });
      }
      if (name === "cuso_get_checkout_link") {
        return mcpOk(body.id, {
          projectId: PROJECT_ID,
          checkoutUrl: "https://checkout.polar.sh/cmo-growth-year",
          planTier: args.planTier ?? null,
          billingInterval: args.billingInterval,
        });
      }
      throw new Error(`Unexpected MCP tool: ${name}`);
    });

    const harness = await CmoHarness.create({
      token: "oauth-first-party-cli",
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 1. /connect twitter -> normalized to provider="x" and opens connectUrl
    const connectRes = await harness.executeInput("/connect twitter", {
      openUrl: (url) => openedUrls.push(url),
    });
    expect(connectRes.toolName).toBe("cuso_connect_channel");
    expect(openedUrls).toContain("https://api.sokosumi.com/oauth/x");
    expect(connectRes.text).toContain("https://api.sokosumi.com/oauth/x");

    // 2. /approve -> discovers draft strategyId and calls confirmDirect: true
    const approveRes = await harness.executeInput("/approve", {
      openUrl: (url) => openedUrls.push(url),
    });
    expect(approveRes.toolName).toBe("cuso_strategy_approve");
    expect(approveRes.text).toContain("Strategy approved.");
    expect(
      toolCalls.find((c) => c.name === "cuso_strategy_approve")?.args,
    ).toEqual({
      projectId: PROJECT_ID,
      strategyId: "019a0000-0000-7000-8000-000000000099",
      confirmDirect: true,
    });

    // An agent token cannot approve: the owner gets the link by email.
    approvalByEmail = true;
    const emailedRes = await harness.executeInput("/approve", {
      openUrl: (url) => openedUrls.push(url),
    });
    expect(emailedRes.text).toContain("Check your email");

    // 3. /subscribe growth yearly -> calls cuso_get_checkout_link and opens Polar URL
    const subRes = await harness.executeInput("/subscribe growth yearly", {
      openUrl: (url) => openedUrls.push(url),
    });
    expect(subRes.toolName).toBe("cuso_get_checkout_link");
    expect(openedUrls).toContain("https://checkout.polar.sh/cmo-growth-year");
    expect(
      toolCalls.find((c) => c.name === "cuso_get_checkout_link")?.args,
    ).toEqual({
      projectId: PROJECT_ID,
      planTier: "growth",
      billingInterval: "year",
    });

    // 4. `cmo subscribe --no-open` prints checkoutUrl without opening browser
    const out: string[] = [];
    const openedWithNoOpen: string[] = [];
    const exitCode = await runCmoCli({
      argv: ["subscribe", "starter", "--no-open", "--token", "oauth-cli"],
      io: {
        stdout: (line) => out.push(line),
        stderr: () => undefined,
        isTTY: false,
      },
      cwd: workDir,
      configStore: { configPath },
      fetchImpl: fetchMock as unknown as typeof fetch,
      openUrl: (url) => openedWithNoOpen.push(url),
    });
    expect(exitCode).toBe(0);
    expect(openedWithNoOpen).toEqual([]);
    expect(out.join("\n")).toContain(
      "https://checkout.polar.sh/cmo-growth-year",
    );
  });
});

describe("redactInput", () => {
  it("masks every argument form of /login", () => {
    expect(redactInput("/login --token secret-value")).toBe(
      "/login [redacted]",
    );
    expect(redactInput("/login --token=secret-value")).toBe(
      "/login [redacted]",
    );
    expect(redactInput("/LOGIN   secret-value")).toBe("/login [redacted]");
    expect(redactInput("  /login\tsecret-value")).toBe("/login [redacted]");
  });

  it("leaves other input as typed", () => {
    expect(redactInput("/login")).toBe("/login");
    expect(redactInput("/login ")).toBe("/login ");
    expect(redactInput("what is my --token count?")).toBe(
      "what is my --token count?",
    );
  });
});
