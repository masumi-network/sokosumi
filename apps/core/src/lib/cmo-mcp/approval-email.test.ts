import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  createCmoHumanApprovalLink: vi.fn(),
  incrementRedisRateLimit: vi.fn(),
  isProductionEnvironment: vi.fn(),
  sendEmail: vi.fn(),
  userFindUnique: vi.fn(),
}));

vi.mock("@/clients/email.client", () => ({ sendEmail: h.sendEmail }));
vi.mock("@/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/env")>()),
  isProductionEnvironment: h.isProductionEnvironment,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: { user: { findUnique: h.userFindUnique } },
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: h.incrementRedisRateLimit,
}));
vi.mock("./callbacks", () => ({
  APPROVAL_LINK_TTL_MS: 900_000,
  createCmoHumanApprovalLink: h.createCmoHumanApprovalLink,
}));

import { emailCmoHumanApprovalLink } from "./approval-email";
import { resetCmoMcpRateLimitForTests } from "./rate-limit";

const APPROVAL_URL = "https://mcp.cmo.xyz/callbacks/approve?token=signed";
const EXPIRES_AT = "2026-12-29T12:15:00.000Z";

const send = (userId = "user-1") =>
  emailCmoHumanApprovalLink(
    {
      action: "approve_strategy",
      userId,
      projectId: "project-1",
      workspaceId: "workspace-1",
      strategyId: "strategy-1",
      strategyUpdatedAt: "2026-12-29T12:00:00.000Z",
      requestUrl: "https://mcp.cmo.xyz/",
      hostHeader: "mcp.cmo.xyz",
    },
    "acme.example",
  );

describe("emailCmoHumanApprovalLink", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetCmoMcpRateLimitForTests();
    h.isProductionEnvironment.mockReturnValue(false);
    h.userFindUnique.mockResolvedValue({
      email: "owner@acme.example",
      name: "Owner",
    });
    h.createCmoHumanApprovalLink.mockResolvedValue({
      approvalUrl: APPROVAL_URL,
      token: "signed",
      expiresAt: EXPIRES_AT,
    });
  });

  it("sends the link to the account address and answers only when it expires", async () => {
    await expect(send()).resolves.toEqual({ expiresAt: EXPIRES_AT });

    expect(h.sendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: "owner@acme.example",
        html: expect.stringContaining(APPROVAL_URL),
        headers: { "Auto-Submitted": "auto-generated" },
      }),
    );
  });

  it("stops after 60 emails an hour, for that person only", async () => {
    for (let sent = 0; sent < 60; sent += 1) await send();

    await expect(send()).rejects.toMatchObject({ status: 429 });
    expect(h.sendEmail).toHaveBeenCalledTimes(60);
    expect(h.createCmoHumanApprovalLink).toHaveBeenCalledTimes(60);
    await expect(send("user-2")).resolves.toEqual({ expiresAt: EXPIRES_AT });
  });

  it("refuses in production while Redis is unavailable", async () => {
    h.isProductionEnvironment.mockReturnValue(true);

    await expect(send()).rejects.toMatchObject({ status: 503 });
    expect(h.createCmoHumanApprovalLink).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("makes no link for an account that no longer exists", async () => {
    h.userFindUnique.mockResolvedValue(null);

    await expect(send()).rejects.toMatchObject({ status: 404 });
    expect(h.createCmoHumanApprovalLink).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });
});
