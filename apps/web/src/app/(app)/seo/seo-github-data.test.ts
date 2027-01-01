// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSeoGithubOffer } from "./seo-github-data";

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  listIntegrations: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/auth.server", () => ({ getSession: m.getSession }));
vi.mock("@/lib/services/soko-bot.service", () => ({
  sokoBotService: { listIntegrations: m.listIntegrations },
}));

const signedIn = (activeOrganizationId: string | null) => ({
  user: { id: "member" },
  session: { activeOrganizationId },
});
const integrations = (status?: string, configured = true) => ({
  configured,
  githubApps: [{ access: "read_only" }],
  integrations: status ? [{ provider: "github", status }] : [],
});

describe("SEO GitHub offer", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.getSession.mockResolvedValue(signedIn("org"));
    m.listIntegrations.mockResolvedValue(integrations());
  });

  it("names the member and workspace a dismissal belongs to", async () => {
    await expect(loadSeoGithubOffer()).resolves.toEqual({
      viewer: "member:org",
    });
    m.getSession.mockResolvedValue(signedIn(null));
    await expect(loadSeoGithubOffer()).resolves.toEqual({
      viewer: "member:personal",
    });
    // The member's own Soko Bot: no shared bot id.
    expect(m.listIntegrations).toHaveBeenCalledWith();
  });

  it.each(["PENDING", "FAILED", "REVOKED"])(
    "offers GitHub while its connection is %s",
    async (status) => {
      m.listIntegrations.mockResolvedValue(integrations(status));
      await expect(loadSeoGithubOffer()).resolves.not.toBeNull();
    },
  );

  it("offers nothing when connected or when connecting is unavailable", async () => {
    m.listIntegrations.mockResolvedValue(integrations("ACTIVE"));
    await expect(loadSeoGithubOffer()).resolves.toBeNull();
    m.listIntegrations.mockResolvedValue(integrations(undefined, false));
    await expect(loadSeoGithubOffer()).resolves.toBeNull();
    m.listIntegrations.mockResolvedValue({ ...integrations(), githubApps: [] });
    await expect(loadSeoGithubOffer()).resolves.toBeNull();
    // A member without a Soko Bot reads as an error here.
    m.listIntegrations.mockRejectedValue(new Error("Soko Bot not found"));
    await expect(loadSeoGithubOffer()).resolves.toBeNull();
    m.getSession.mockResolvedValue(null);
    await expect(loadSeoGithubOffer()).resolves.toBeNull();
  });
});
