import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBrowserOAuthLogin } from "../src/auth/oauth.js";
import { runCmoCli } from "../src/cli/run.js";
import { CmoHarness } from "../src/harness/engine.js";
import {
  buildLaunchChannelRows,
  formatBrandQuickRead,
  formatOnboardingStatusText,
  formatStrategySlide,
} from "../src/onboarding/formatters.js";
import {
  buildOnboardingStatusPayload,
  deriveWizardStep,
  type OnboardingOverview,
  readSelfiePhotoBase64,
  type StrategyPlanPayload,
} from "../src/onboarding/state.js";

const PROJECT_ID = "019a0000-0000-7000-8000-000000000042";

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

function makeOverview(
  overrides: Partial<OnboardingOverview> = {},
): OnboardingOverview {
  return {
    projectId: PROJECT_ID,
    businessName: "Acme",
    websiteUrl: "https://acme.example",
    stage: "researching",
    brandBrainConfirmed: false,
    hasStrategy: false,
    hasApprovedStrategy: false,
    viewerCanApprove: true,
    presenterSet: false,
    subscriptionActive: false,
    billing: { status: "inactive", hasTesterCredits: false },
    activeChannels: [],
    ...overrides,
  };
}

describe("deriveWizardStep state machine", () => {
  it("maps every lifecycle stage and billing/channel combination deterministically", () => {
    expect(
      deriveWizardStep({ authenticated: false, cusos: [], overview: null }),
    ).toBe("auth");
    expect(
      deriveWizardStep({ authenticated: true, cusos: [], overview: null }),
    ).toBe("hire");
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({ stage: "awaiting_subscription" }),
      }),
    ).toBe("subscribe");
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({ stage: "researching" }),
      }),
    ).toBe("research");
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({ stage: "brand_brain_ready" }),
      }),
    ).toBe("brand");
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({ stage: "planning" }),
      }),
    ).toBe("planning");
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({ stage: "strategy_ready" }),
      }),
    ).toBe("strategy");
    // Approved strategy but not yet subscribed -> subscribe
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({
          stage: "producing",
          hasApprovedStrategy: true,
          subscriptionActive: false,
        }),
      }),
    ).toBe("subscribe");
    // Tester credits unlock launch even without paid Polar subscription
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({
          stage: "producing",
          hasApprovedStrategy: true,
          subscriptionActive: false,
          billing: { hasTesterCredits: true },
          activeChannels: [],
        }),
      }),
    ).toBe("launch");
    // Acknowledging skip in Launch moves to done
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({
          stage: "active",
          hasApprovedStrategy: true,
          subscriptionActive: true,
          activeChannels: [],
        }),
        launchAcknowledged: true,
      }),
    ).toBe("done");
    // Already connected channel -> done
    expect(
      deriveWizardStep({
        authenticated: true,
        cusos: [{ projectId: PROJECT_ID, businessName: "Acme" }],
        overview: makeOverview({
          stage: "active",
          hasApprovedStrategy: true,
          subscriptionActive: true,
          activeChannels: [{ id: "ch-1", provider: "linkedin" }],
        }),
      }),
    ).toBe("done");
  });
});

describe("Onboarding terminal formatters", () => {
  const sampleStrategy: StrategyPlanPayload = {
    thesis:
      "Own developer-first reliability proof on LinkedIn and X before scaling paid capture.",
    goal: "Book 25 qualified founder demos in 4 weeks",
    who: {
      summary: "Technical founders at 5-50 person B2B SaaS teams",
      role: "CTO / Co-founder",
      pain: "Zero time to run consistent marketing",
      trigger: "Just shipped v2 or closed seed round",
      objections: ["AI content sounds generic"],
    },
    topicMix: [
      { topic: "Proof", share: 60 },
      { topic: "How-to", share: 25 },
      { topic: "Offer", share: 15 },
    ],
    offer: {
      headline: "Free 14-day autonomous marketing sprint",
      path: ["LinkedIn tear-down", "Landing page", "15-min demo"],
      siteFixes: ["Add social proof above the fold"],
    },
    funnel: [
      {
        stage: "Awareness",
        channels: ["linkedin", "x"],
        target: "16 posts/mo",
      },
      {
        stage: "Consideration",
        channels: ["blog", "newsletter"],
        target: "6 pieces/mo",
      },
      {
        stage: "Conversion",
        channels: ["linkedin"],
        target: "25 demos/mo",
      },
    ],
    channels: [
      {
        channel: "linkedin",
        tier: "Primary",
        cadence: "4x/week",
        reason: "Where B2B buyers evaluate tools",
      },
      {
        channel: "tiktok",
        skipped: true,
        reason: "Low ICP density right now",
      },
    ],
    examples: [
      {
        channel: "linkedin",
        format: "Teardown",
        hook: "Why 80% of seed-stage landing pages leak demos",
      },
    ],
    tracking: [{ metric: "Qualified demos", target: "25 / month" }],
    ads: { monthlyBudget: 500, currency: "USD" },
  };

  it("renders all 6 Strategy Deck slides within 80 columns and renders the tapering Unicode funnel", () => {
    for (let i = 0; i < 6; i++) {
      const slide = formatStrategySlide(i, sampleStrategy);
      expect(slide.lines.length).toBeGreaterThan(0);
      for (const line of slide.lines) {
        expect(line.length).toBeLessThanOrEqual(80);
      }
    }
    const funnelSlide = formatStrategySlide(3, sampleStrategy);
    expect(funnelSlide.lines.join("\n")).toContain("AWARENESS");
    expect(funnelSlide.lines.join("\n")).toContain("CONVERSION");
    expect(funnelSlide.lines.join("\n")).toContain("█");

    const icpSlide = formatStrategySlide(1, sampleStrategy);
    expect(icpSlide.lines.join("\n")).toContain("60% Proof");
  });

  it("formats Brand Brain quick read and connected-only Launch channel rows", () => {
    const quick = formatBrandQuickRead({
      summary: "Developer marketing autopilot",
      audience: ["B2B SaaS founders"],
      voice: { tone: "Direct and concrete" },
    });
    expect(quick.join("\n")).toContain("Developer marketing autopilot");

    const rows = buildLaunchChannelRows({
      channelsStatus: {
        projectId: PROJECT_ID,
        businessName: "Acme",
        channels: [
          {
            id: "conn-li",
            provider: "linkedin",
            status: "ACTIVE",
            externalHandle: "@acme",
          },
        ],
        manualChannels: ["x"],
        dismissedChannels: ["tiktok"],
      },
      calendar: [
        { channel: "linkedin" },
        { channel: "linkedin" },
        { channel: "x" },
        { channel: "instagram" },
        { channel: "tiktok" },
        { channel: "blog" },
      ],
    });

    const byChannel = new Map(rows.map((r) => [r.channel, r]));
    expect(byChannel.get("linkedin")?.mode).toBe("connected");
    expect(byChannel.get("x")?.mode).toBe("manual");
    expect(byChannel.get("instagram")?.mode).toBe("parked");
    expect(byChannel.get("tiktok")?.mode).toBe("dismissed");
    expect(byChannel.get("blog")?.mode).toBe("no_oauth");
  });
});

describe("readSelfiePhotoBase64", () => {
  let workDir = "";

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "cmo-cli-selfie-"));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("reads valid JPEG/PNG/WebP photos and rejects unsupported or oversized files", async () => {
    await writeFile(
      join(workDir, "founder.jpg"),
      Buffer.from("fake-jpeg-bytes"),
    );
    const loaded = await readSelfiePhotoBase64("founder.jpg", workDir);
    expect(loaded.base64).toBe(
      Buffer.from("fake-jpeg-bytes").toString("base64"),
    );

    await writeFile(join(workDir, "phone.heic"), Buffer.from("heic"));
    await expect(readSelfiePhotoBase64("phone.heic", workDir)).rejects.toThrow(
      /Unsupported photo format/i,
    );

    await writeFile(
      join(workDir, "huge.png"),
      Buffer.alloc(3 * 1024 * 1024 + 5),
    );
    await expect(readSelfiePhotoBase64("huge.png", workDir)).rejects.toThrow(
      /under 3 MB/i,
    );
  });
});

describe("cmo init CLI headless, hire, selfie, and first-party OAuth client", () => {
  let workDir = "";
  let configPath = "";

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "cmo-cli-init-"));
    configPath = join(workDir, "config.json");
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it("reports --status --json cleanly and returns exit code 2 when non-TTY onboarding needs interaction", async () => {
    const out: string[] = [];
    const codeStatus = await runCmoCli({
      argv: ["init", "--status", "--json"],
      io: { stdout: (s) => out.push(s), stderr: () => undefined, isTTY: false },
      cwd: workDir,
      configStore: { configPath, env: {} },
    });
    expect(codeStatus).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      authenticated: false,
      wizardStep: "auth",
    });

    const out2: string[] = [];
    const codeNonTty = await runCmoCli({
      argv: ["init", "--json"],
      io: {
        stdout: (s) => out2.push(s),
        stderr: () => undefined,
        isTTY: false,
      },
      cwd: workDir,
      configStore: { configPath, env: {} },
    });
    expect(codeNonTty).toBe(2);
    const payload = buildOnboardingStatusPayload({
      authenticated: false,
      cusos: [],
      overview: null,
    });
    expect(formatOnboardingStatusText(payload)).toContain("Step:        auth");
  });

  it("calls cuso_hire and cuso_presenter via `cmo init <url> --selfie <path>`", async () => {
    await writeFile(join(workDir, "me.webp"), Buffer.from("webp-selfie"));
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        id: number;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
      calls.push({ name, args });

      if (name === "cuso_list") return mcpOk(body.id, { cusos: [] });
      if (name === "cuso_hire") {
        return mcpOk(body.id, {
          projectId: PROJECT_ID,
          businessName: "Acme",
          websiteUrl: "https://acme.example",
          stage: "researching",
        });
      }
      if (name === "cuso_presenter") {
        return mcpOk(body.id, { projectId: PROJECT_ID, presenterSet: true });
      }
      if (name === "cuso_get_status") {
        return mcpOk(
          body.id,
          makeOverview({ stage: "researching", presenterSet: true }),
        );
      }
      throw new Error(`Unexpected tool: ${name}`);
    });

    const out: string[] = [];
    const code = await runCmoCli({
      argv: [
        "init",
        "https://acme.example",
        "--brand",
        "Acme",
        "--selfie",
        "me.webp",
        "--json",
        "--token",
        "oauth-jwt-token",
      ],
      io: { stdout: (s) => out.push(s), stderr: () => undefined, isTTY: false },
      cwd: workDir,
      configStore: { configPath, env: {} },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(code).toBe(2); // still researching -> interactive wizard needed
    expect(calls.map((c) => c.name)).toEqual([
      "cuso_list",
      "cuso_hire",
      "cuso_presenter",
      "cuso_get_status",
    ]);
    expect(calls[1]?.args).toEqual({
      websiteUrl: "https://acme.example",
      businessName: "Acme",
    });
    expect(calls[2]?.args).toMatchObject({
      projectId: PROJECT_ID,
      action: "set",
      consent: true,
    });
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      projectId: PROJECT_ID,
      wizardStep: "research",
      progress: { presenterSet: true },
    });

    // `/init` slash command returns kind="init" for TUI handoff
    const harness = await CmoHarness.create({
      token: "oauth-jwt-token",
      cwd: workDir,
      configStore: { configPath, env: {} },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const slashRes = await harness.executeInput(
      "/init https://beta.example Beta",
    );
    expect(slashRes.kind).toBe("init");
    expect(slashRes.data).toEqual({
      websiteUrl: "https://beta.example",
      businessName: "Beta",
    });
  });

  it("uses configured first-party CLI OAuth clientId without dynamic client registration", async () => {
    let registeredDcr = false;
    let openedAuthUrl = "";

    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/.well-known/oauth-protected-resource")) {
        return new Response(
          JSON.stringify({
            resource: "https://mcp.cmo.xyz",
            authorization_servers: ["https://api.sokosumi.com/auth/cmo"],
            scopes_supported: ["cmo:mcp"],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/.well-known/oauth-authorization-server")) {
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
      if (url.includes("/oauth2/register")) {
        registeredDcr = true;
        return new Response(JSON.stringify({ client_id: "dcr-id" }), {
          status: 201,
        });
      }
      if (url.includes("/oauth2/token")) {
        return new Response(
          JSON.stringify({
            access_token: "first-party-cli-token",
            refresh_token: "refresh-1",
            expires_in: 3600,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Unauthorized", { status: 401 });
    });

    const record = await runBrowserOAuthLogin({
      mcpUrl: "https://mcp.cmo.xyz",
      clientId: "cmo-cli-first-party",
      fetchImpl: fetchMock as unknown as typeof fetch,
      openUrl: (authUrl) => {
        openedAuthUrl = authUrl;
        const parsed = new URL(authUrl);
        const redirectUri = parsed.searchParams.get("redirect_uri")!;
        const state = parsed.searchParams.get("state")!;
        void globalThis.fetch(`${redirectUri}?code=abc&state=${state}`);
      },
    });

    expect(registeredDcr).toBe(false);
    expect(new URL(openedAuthUrl).searchParams.get("client_id")).toBe(
      "cmo-cli-first-party",
    );
    expect(record.clientId).toBe("cmo-cli-first-party");
    expect(record.accessToken).toBe("first-party-cli-token");
  });
});
