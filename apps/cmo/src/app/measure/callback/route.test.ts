import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSession, setAuditAccess } = vi.hoisted(() => ({
  getSession: vi.fn(),
  setAuditAccess: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../../../lib/auth", () => ({
  getAuth: () => ({ api: { getSession } }),
}));
const { finalizeMeasurement, connectMeasurement, loadOverview } = vi.hoisted(
  () => ({
    connectMeasurement: vi.fn(),
    loadOverview: vi.fn(),
    finalizeMeasurement: vi.fn(),
  }),
);
vi.mock("../../cmo-actions", () => ({
  setAuditAccess,
  finalizeMeasurement,
  connectMeasurement,
  loadOverview,
}));

import { GET } from "./route";

const callback = (query: string) =>
  GET(new NextRequest(`http://localhost:3110/measure/callback?${query}`));

describe("measure callback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("sends a connection from an older strategy page back to hiring", async () => {
    finalizeMeasurement.mockResolvedValue(true);
    const response = await callback(
      "provider=shopify&from=onboarding&project=project-2&status=success",
    );
    expect(finalizeMeasurement).toHaveBeenCalledWith(
      "project-2",
      "shopify",
      null,
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3110/?project=project-2",
    );
  });

  it("returns to Launch when the connection started there", async () => {
    finalizeMeasurement.mockResolvedValue(true);
    const response = await callback(
      "provider=shopify&from=launch&project=project-2&status=success",
    );
    expect(finalizeMeasurement).toHaveBeenCalledWith(
      "project-2",
      "shopify",
      null,
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3110/?project=project-2",
    );
  });

  it("hands Composio's session on, so Cuso's bot redeems it", async () => {
    finalizeMeasurement.mockResolvedValue(true);
    await callback(
      "provider=shopify&from=onboarding&project=project-2&session_uri=one-use",
    );
    expect(finalizeMeasurement).toHaveBeenCalledWith(
      "project-2",
      "shopify",
      "one-use",
    );
  });

  it("reopens the wizard dialog on the same project even when Google is cancelled", async () => {
    const response = await callback(
      "provider=google_analytics&from=research&project=project-2&status=cancelled",
    );
    expect(finalizeMeasurement).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost:3110/?from=research&measure=failed&retry=google_analytics&project=project-2",
    );
  });

  it.each([
    ["matching pair", "active", "project-2", "flow", true],
    ["pending", "pending", "project-2", "flow", false],
    ["another project", "active", "other", "flow", false],
    ["another attempt", "active", "project-2", "old", false],
    ["cancelled", "cancelled", "project-2", "flow", false],
  ] as const)(
    "continues to Search Console only after Analytics is active: %s",
    async (_, status, project, pair, continues) => {
      const request = new NextRequest(
        `http://localhost:3110/measure/callback?provider=google_analytics&from=research&project=project-2&pair=flow&status=${status}`,
      );
      request.cookies.set("cmo-google-pair-" + project, pair);
      finalizeMeasurement.mockResolvedValue(true);
      loadOverview.mockResolvedValue({
        measurement: [
          {
            provider: "google_analytics",
            status: status === "active" ? "connected" : "pending",
          },
          { provider: "google_search_console", status: "none" },
        ],
      });
      connectMeasurement.mockResolvedValue({
        url: "https://connect.example/second",
        error: null,
      });
      const response = await GET(request);
      if (continues) {
        expect(connectMeasurement).toHaveBeenCalledWith(
          "project-2",
          "google_search_console",
          "research",
        );
        expect(response.headers.get("location")).toBe(
          "https://connect.example/second",
        );
        expect(response.cookies.get("cmo-google-pair-project-2")?.value).toBe(
          "",
        );
      } else {
        expect(connectMeasurement).not.toHaveBeenCalled();
        const location = response.headers.get("location");
        expect(location).toContain("project=project-2");
        if (status === "active") {
          expect(location).toContain(
            "from=research&retry=google_search_console",
          );
        } else {
          expect(location).toContain("measure=failed");
        }
      }
    },
  );

  it("continues an SEO pair once and returns the second approval to SEO", async () => {
    const request = new NextRequest(
      "http://localhost:3110/measure/callback?provider=google_analytics&from=seo&project=project-2&pair=flow",
    );
    request.cookies.set("cmo-google-pair-project-2", "flow");
    finalizeMeasurement.mockResolvedValue(true);
    loadOverview.mockResolvedValue({
      measurement: [
        { provider: "google_analytics", status: "connected" },
        { provider: "google_search_console", status: "none" },
      ],
    });
    connectMeasurement.mockResolvedValue({
      url: "https://connect.example/second",
      error: null,
    });
    const response = await GET(request);
    expect(connectMeasurement).toHaveBeenCalledExactlyOnceWith(
      "project-2",
      "google_search_console",
      "seo",
    );
    expect(response.cookies.get("cmo-google-pair-project-2")?.value).toBe("");
    const back = await callback(
      "provider=google_search_console&from=seo&project=project-2",
    );
    expect(back.headers.get("location")).toBe(
      "http://localhost:3110/seo?project=project-2",
    );
    expect(connectMeasurement).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["approved", "owner", "proof", "success", true],
    ["another person", "other", "proof", "success", false],
    ["expired", "owner", "stale", "success", false],
    ["denied", "owner", "proof", "cancelled", false],
  ] as const)(
    "checks the explicit SEO Bot choice at the last callback: %s",
    async (_, user, nonce, status, approved) => {
      getSession.mockResolvedValue({ user: { id: user } });
      setAuditAccess.mockResolvedValue(null);
      finalizeMeasurement.mockResolvedValue(true);
      loadOverview.mockResolvedValue({
        measurement: [
          { provider: "google_search_console", status: "connected" },
        ],
      });
      const request = new NextRequest(
        `http://localhost:3110/measure/callback?provider=google_search_console&project=project-2&from=seo&status=${status}&audit=proof`,
      );
      request.cookies.set(
        "cmo-audit-project-2",
        JSON.stringify({
          user: "owner",
          provider: "google_search_console",
          from: "seo",
          nonce,
          access: "both",
        }),
      );
      const result = await GET(request);
      if (approved) {
        expect(setAuditAccess).toHaveBeenCalledExactlyOnceWith(
          "project-2",
          "both",
        );
        expect(result.cookies.get("cmo-audit-project-2")?.value).toBe("");
      } else expect(setAuditAccess).not.toHaveBeenCalled();
      expect(connectMeasurement).not.toHaveBeenCalled();
    },
  );

  it("reports an expired Google pair without granting access or reopening Google", async () => {
    getSession.mockResolvedValue({ user: { id: "owner" } });
    finalizeMeasurement.mockResolvedValue(true);
    loadOverview.mockResolvedValue({
      measurement: [{ provider: "google_analytics", status: "connected" }],
    });
    const request = new NextRequest(
      "http://localhost:3110/measure/callback?provider=google_analytics&from=seo&project=project-2&pair=expired&audit=proof",
    );
    request.cookies.set(
      "cmo-audit-project-2",
      JSON.stringify({
        user: "owner",
        provider: "google_analytics",
        from: "seo",
        nonce: "proof",
        access: "both",
      }),
    );
    expect((await GET(request)).headers.get("location")).toContain(
      "measure=audit",
    );
    expect(setAuditAccess).not.toHaveBeenCalled();
    expect(connectMeasurement).not.toHaveBeenCalled();
  });

  it("stops a paired setup when Google returns an explicit denial", async () => {
    const request = new NextRequest(
      "http://localhost:3110/measure/callback?provider=google_analytics&from=research&project=project-2&pair=flow&error=access_denied",
    );
    request.cookies.set("cmo-google-pair-project-2", "flow");
    const response = await GET(request);
    expect(finalizeMeasurement).not.toHaveBeenCalled();
    expect(connectMeasurement).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain(
      "measure=failed&retry=both",
    );
    expect(response.cookies.get("cmo-google-pair-project-2")?.value).toBe("");
  });

  it.each(["google_analytics", "google_search_console"])(
    "returns %s to SEO after connecting",
    async (provider) => {
      finalizeMeasurement.mockResolvedValue(true);
      const response = await callback(
        `provider=${provider}&from=seo&project=project-2`,
      );
      expect(response.headers.get("location")).toBe(
        "http://localhost:3110/seo?project=project-2",
      );
    },
  );

  it("returns to the Results page in the app", async () => {
    finalizeMeasurement.mockResolvedValue(true);
    const response = await callback(
      "provider=google_analytics&from=app&project=project-2",
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3110/results?project=project-2",
    );
  });

  it("returns to Channels when the connect started there", async () => {
    finalizeMeasurement.mockResolvedValue(true);
    const response = await callback(
      "provider=google_search_console&from=channels&project=project-2",
    );
    expect(response.headers.get("location")).toBe(
      "http://localhost:3110/channels?project=project-2",
    );
  });

  it("says it failed for a refusal or an unknown source", async () => {
    const refused = await callback(
      "provider=shopify&project=project-2&status=failed",
    );
    const unknown = await callback("provider=gmail&project=project-2");
    expect(finalizeMeasurement).not.toHaveBeenCalled();
    expect(refused.headers.get("location")).toContain("measure=failed");
    expect(unknown.headers.get("location")).toContain("measure=failed");
  });

  it("finishes nothing without the Project it started from", async () => {
    const response = await callback("provider=shopify&from=app");
    expect(finalizeMeasurement).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("measure=failed");
  });
});
