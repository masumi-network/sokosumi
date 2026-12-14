import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/db/prisma");
});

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

  const { auth } = await import("./auth");
  const context = await auth.$context;
  return { context, resource, update };
}

describe("OAuth resource seeding at startup", () => {
  it("never accesses oauthResource in maintenance mode", async () => {
    const { resource } = await startAuth(true);
    expect(resource).not.toHaveBeenCalled();
  });

  it("merges existing resources and allows all three for registration outside maintenance", async () => {
    const { context, update } = await startAuth(false);
    const { origin } = new URL(context.baseURL);
    const identifiers = [
      `${origin}/mcp`,
      `${origin}/mcp/cmo`,
      "https://mcp.cmo.xyz",
    ];
    expect(update.mock.calls.map(([{ where }]) => where.identifier)).toEqual(
      identifiers,
    );
    expect(context.getPlugin("oauth-provider")?.options).toMatchObject({
      resourceSeedMode: "merge",
      clientRegistrationAllowedResources: identifiers,
    });
  });
});
