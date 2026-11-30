import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireCuso: vi.fn(),
  finalizeProjectSocialConnection: vi.fn(),
  scheduleSocialAccountRefresh: vi.fn(),
}));

vi.mock("@/services/cmo-cuso.service", () => ({
  requireCuso: mocks.requireCuso,
}));
vi.mock("@/services/project-social-connections.service", () => ({
  finalizeProjectSocialConnection: mocks.finalizeProjectSocialConnection,
}));
vi.mock("@/services/social-account-sync", () => ({
  scheduleSocialAccountRefresh: mocks.scheduleSocialAccountRefresh,
}));

import { SocialAccountChoiceRequiredError } from "@/helpers/social-account-choice";

import {
  createCmoMcpCallbacksRouter,
  signCmoSocialCallbackState,
  verifyCmoSocialCallbackState,
} from "./callbacks";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "user-cmo-1";

describe("CMO MCP zero-website browser callbacks", () => {
  beforeEach(() => {
    mocks.requireCuso.mockReset();
    mocks.finalizeProjectSocialConnection.mockReset();
    mocks.scheduleSocialAccountRefresh.mockReset();
    mocks.requireCuso.mockResolvedValue({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      sokoBotId: "33333333-3333-4333-8333-333333333333",
    });
    mocks.scheduleSocialAccountRefresh.mockResolvedValue(undefined);
  });

  it("signs and verifies HMAC-SHA256 social callback state and rejects tampered or expired tokens", () => {
    const now = Date.now();
    const token = signCmoSocialCallbackState(
      {
        userId: USER_ID,
        projectId: PROJECT_ID,
        workspaceId: WORKSPACE_ID,
        provider: "x",
      },
      now,
    );

    expect(verifyCmoSocialCallbackState(token, now + 1_000)).toMatchObject({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "x",
    });

    const tampered = `${token.slice(0, -2)}aa`;
    expect(verifyCmoSocialCallbackState(tampered, now + 1_000)).toBeNull();
    expect(
      verifyCmoSocialCallbackState(token, now + 16 * 60 * 1_000),
    ).toBeNull();
  });

  it("renders zero-Sokosumi HTML for Polar subscription completion and cancellation", async () => {
    const app = createCmoMcpCallbacksRouter();

    const paid = await app.request(
      `https://mcp.cmo.xyz/polar-done?projectId=${PROJECT_ID}`,
    );
    const paidHtml = await paid.text();
    expect(paid.status).toBe(200);
    expect(paid.headers.get("Content-Security-Policy")).toContain(
      "default-src 'none'",
    );
    expect(paidHtml).toContain("Subscribed");
    expect(paidHtml).toContain("CMO.xyz by Sumico, Inc.");
    expect(paidHtml).not.toMatch(/sokosumi/i);

    const cancelled = await app.request(
      `https://mcp.cmo.xyz/polar-done?projectId=${PROJECT_ID}&cancelled=1`,
    );
    const cancelledHtml = await cancelled.text();
    expect(cancelled.status).toBe(200);
    expect(cancelledHtml).toContain("Checkout cancelled");
    expect(cancelledHtml).not.toMatch(/sokosumi/i);
  });

  it("finalizes a single-account social OAuth callback without a web session", async () => {
    mocks.finalizeProjectSocialConnection.mockResolvedValue({ id: "conn-1" });
    const state = signCmoSocialCallbackState({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "x",
    });
    const app = createCmoMcpCallbacksRouter();

    const response = await app.request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connectedAccountId=ca_123&proof=pf_9`,
    );
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("X connected");
    expect(html).toContain("Close this tab and return to your agent.");
    expect(html).not.toMatch(/sokosumi/i);
    expect(mocks.finalizeProjectSocialConnection).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      connectionId: "ca_123",
      callbackProof: "pf_9",
      offerChoice: true,
    });
    expect(mocks.scheduleSocialAccountRefresh).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      connectionId: "conn-1",
      trigger: "connect",
    });
  });

  it("renders an account picker when LinkedIn/Facebook returns multiple pages and completes via POST /social/choose", async () => {
    mocks.finalizeProjectSocialConnection
      .mockRejectedValueOnce(
        new SocialAccountChoiceRequiredError([
          {
            id: "page-1",
            name: "Acme Corp",
            handle: "acme",
            kind: "page",
          },
          {
            id: "profile-1",
            name: "Founder",
            handle: "founder",
            kind: "profile",
          },
        ]),
      )
      .mockResolvedValueOnce({ id: "conn-li-1" });

    const state = signCmoSocialCallbackState({
      userId: USER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      provider: "linkedin",
    });
    const app = createCmoMcpCallbacksRouter();

    const pickerResponse = await app.request(
      `https://mcp.cmo.xyz/social?state=${encodeURIComponent(state)}&connection=zn_1&proof=pf_1&pendingDataToken=pdt_1&connect_token=ct_1`,
    );
    const pickerHtml = await pickerResponse.text();
    expect(pickerResponse.status).toBe(200);
    expect(pickerHtml).toContain("Acme Corp");
    expect(pickerHtml).not.toMatch(/sokosumi/i);

    const tokenMatch = /name="choiceToken" value="([^"]+)"/.exec(pickerHtml);
    expect(tokenMatch?.[1]).toBeTruthy();

    const submitResponse = await app.request(
      "https://mcp.cmo.xyz/social/choose",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          choiceToken: tokenMatch?.[1] ?? "",
          accountChoiceId: "page-1",
        }).toString(),
      },
    );
    const doneHtml = await submitResponse.text();
    expect(submitResponse.status).toBe(200);
    expect(doneHtml).toContain("LinkedIn connected");
    expect(mocks.finalizeProjectSocialConnection).toHaveBeenLastCalledWith({
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      userId: USER_ID,
      connectionId: "zn_1",
      callbackProof: "pf_1",
      pendingDataToken: "pdt_1",
      connectToken: "ct_1",
      accountChoiceId: "page-1",
      offerChoice: true,
    });
  });

  it("rejects tampered social callback state without calling finalize", async () => {
    const app = createCmoMcpCallbacksRouter();
    const response = await app.request(
      "https://mcp.cmo.xyz/social?state=invalid.token&connectedAccountId=ca_123",
    );
    expect(response.status).toBe(400);
    expect(mocks.finalizeProjectSocialConnection).not.toHaveBeenCalled();
  });
});
