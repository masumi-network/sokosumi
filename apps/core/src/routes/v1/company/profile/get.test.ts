import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  readCompanyProfile: vi.fn(),
}));

vi.mock("../context", () => ({ companyActor: mocks.actor }));
vi.mock("@/services/company.service", () => ({
  readCompanyProfile: mocks.readCompanyProfile,
}));

import mount from "./get";

// A bare OpenAPIHono: the route reads its caller through `companyActor`,
// mocked here, so the auth middleware graph is not needed.
const app = new OpenAPIHono();
mount(app as never);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /v1/company/profile", () => {
  it("answers the profile and that the owner may edit it", async () => {
    mocks.actor.mockResolvedValue({ manage: true });
    mocks.readCompanyProfile.mockResolvedValue({
      profile: { legal: { legalName: "utxo AG" } },
      source: "profile",
    });

    const response = await app.request("/profile");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        profile: { legal: { legalName: "utxo AG" } },
        source: "profile",
        manage: true,
      },
    });
  });

  it("tells a member they cannot manage the profile", async () => {
    mocks.actor.mockResolvedValue({ manage: false });
    mocks.readCompanyProfile.mockResolvedValue({
      profile: null,
      source: "none",
    });

    const response = await app.request("/profile");

    expect(await response.json()).toMatchObject({
      data: { profile: null, source: "none", manage: false },
    });
  });
});
