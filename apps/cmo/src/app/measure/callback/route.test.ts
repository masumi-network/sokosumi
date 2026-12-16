import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { finalizeMeasurement } = vi.hoisted(() => ({
  finalizeMeasurement: vi.fn(),
}));
vi.mock("../../cmo-actions", () => ({ finalizeMeasurement }));

import { GET } from "./route";

const callback = (query: string) =>
  GET(new NextRequest(`http://localhost:3110/measure/callback?${query}`));

describe("measure callback", () => {
  beforeEach(() => finalizeMeasurement.mockReset());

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
      "http://localhost:3110/?from=research&measure=failed&project=project-2",
    );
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
