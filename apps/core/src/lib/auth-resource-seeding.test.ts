import { describe, expect, it, vi } from "vitest";

async function startAuth(maintenance: boolean) {
  vi.resetModules();
  vi.stubEnv("MAINTENANCE_MODE", String(maintenance));

  function existingRow({ where }: { where: { identifier: string } }) {
    return Promise.resolve({
      id: "mcp-resource",
      identifier: where.identifier,
    });
  }
  const update = vi.fn(existingRow);
  const resource = vi.fn(() => ({ findFirst: existingRow, update }));
  vi.doMock("@/lib/db/prisma", () => ({
    default: {
      get oauthResource() {
        return resource();
      },
    },
  }));

  try {
    const { auth } = await import("./auth");
    const context = await auth.$context;
    // Vitest resets mocks before each test, so capture startup calls now.
    return {
      context,
      resourceAccesses: resource.mock.calls.length,
      updatedIdentifiers: update.mock.calls.map(
        ([{ where }]) => where.identifier,
      ),
    };
  } finally {
    vi.unstubAllEnvs();
    vi.doUnmock("@/lib/db/prisma");
  }
}

// Load both auth graphs during collection, outside the per-test timeout.
const maintenance = await startAuth(true);
const normal = await startAuth(false);

describe("OAuth resource seeding at startup", () => {
  it("never accesses oauthResource in maintenance mode", () => {
    expect(maintenance.resourceAccesses).toBe(0);
  });

  it("merges existing resources and allows all three for registration outside maintenance", () => {
    const { context, updatedIdentifiers } = normal;
    const { origin } = new URL(context.baseURL);
    const identifiers = [
      `${origin}/mcp`,
      `${origin}/mcp/cmo`,
      "https://mcp.cmo.xyz",
    ];
    expect(updatedIdentifiers).toEqual(identifiers);
    expect(context.getPlugin("oauth-provider")?.options).toMatchObject({
      resourceSeedMode: "merge",
      clientRegistrationAllowedResources: identifiers,
    });
  });
});
