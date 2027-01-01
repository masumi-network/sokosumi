import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  session: vi.fn(),
  connect: vi.fn(),
  finalize: vi.fn(),
  disconnect: vi.fn(),
  saveKey: vi.fn(),
}));
vi.mock("@/lib/auth/route-session", async () => ({
  ...(await vi.importActual<typeof import("@/lib/auth/route-session")>(
    "@/lib/auth/route-session",
  )),
  readRouteSession: boundary.session,
}));
vi.mock("@/lib/services/seo-connection.service", () => ({
  seoConnectionService: {
    connect: boundary.connect,
    finalize: boundary.finalize,
    disconnect: boundary.disconnect,
    saveKey: boundary.saveKey,
  },
}));

import { CoreApiRequestError } from "@/lib/clients/core.client";
import {
  connectSeoStatisticsAction,
  disconnectSeoStatisticsAction,
  finalizeSeoStatisticsAction,
  saveSeoConnectionKeyAction,
} from "./action";

const actor = { provider: "ga4", viewerId: "owner", organizationId: "org" };
beforeEach(() => {
  vi.clearAllMocks();
  boundary.session.mockResolvedValue({
    status: "authenticated",
    session: {
      user: { id: "owner" },
      session: { activeOrganizationId: "org" },
    },
  });
});
describe("SEO connection action trust boundary", () => {
  it.each([
    { user: { id: "another-owner" }, session: { activeOrganizationId: "org" } },
    { user: { id: "owner" }, session: { activeOrganizationId: "another-org" } },
  ])(
    "refuses stale viewer or workspace context before any provider operation",
    async (session) => {
      boundary.session.mockResolvedValue({ status: "authenticated", session });
      const outcomes = await Promise.all([
        connectSeoStatisticsAction({
          ...actor,
          callbackUrl: "https://preprod.sokosumi.com/seo/connections/callback",
        }),
        finalizeSeoStatisticsAction({ ...actor, sessionUri: "one-use" }),
        disconnectSeoStatisticsAction(actor),
        saveSeoConnectionKeyAction({
          ...actor,
          provider: "plausible",
          key: "secret",
        }),
      ]);
      for (const outcome of outcomes)
        expect(outcome).toMatchObject({
          ok: false,
          error: { status: 409, kind: "seo_viewer_changed" },
        });
      expect(boundary.connect).not.toHaveBeenCalled();
      expect(boundary.finalize).not.toHaveBeenCalled();
      expect(boundary.disconnect).not.toHaveBeenCalled();
      expect(boundary.saveKey).not.toHaveBeenCalled();
    },
  );

  it("preserves the Core status needed to distinguish retryable verification from fresh consent", async () => {
    boundary.finalize.mockRejectedValue(
      new CoreApiRequestError("Unavailable", { status: 503 }),
    );
    expect(
      await finalizeSeoStatisticsAction({
        ...actor,
        connectionId: "ca-native",
      }),
    ).toMatchObject({ ok: false, error: { status: 503 } });
    expect(boundary.finalize).toHaveBeenCalledWith(
      "ga4",
      "ca-native",
      undefined,
    );
  });

  it("sends a trimmed key to Core and never returns it, not even when Core refuses it", async () => {
    boundary.saveKey.mockRejectedValue(
      new CoreApiRequestError("Refused", { status: 422 }),
    );
    const outcome = await saveSeoConnectionKeyAction({
      ...actor,
      provider: "umami",
      key: " secret-key\n",
      address: " https://stats.example.com ",
    });
    expect(boundary.saveKey).toHaveBeenCalledWith("umami", {
      key: "secret-key",
      address: "https://stats.example.com",
    });
    expect(outcome).toMatchObject({ ok: false, error: { status: 422 } });
    expect(JSON.stringify(outcome)).not.toContain("secret-key");
  });

  it.each([
    { provider: "ga4", key: "secret" },
    { provider: "plausible", key: "two words" },
    { provider: "plausible", key: "" },
  ])("does not send $provider with the key '$key'", async (input) => {
    expect(
      await saveSeoConnectionKeyAction({ ...actor, ...input }),
    ).toMatchObject({ ok: false, error: { status: 422 } });
    expect(boundary.saveKey).not.toHaveBeenCalled();
  });

  it("starts no Google approval for a source that a key connects", async () => {
    expect(
      await connectSeoStatisticsAction({
        ...actor,
        provider: "plausible",
        callbackUrl: "https://preprod.sokosumi.com/seo/connections/callback",
      }),
    ).toMatchObject({ ok: false });
    expect(boundary.connect).not.toHaveBeenCalled();
  });
});
