import { afterEach, describe, expect, it, vi } from "vitest";

import { DEPLOYMENT_MATRIX } from "@/test-fixtures/deployment-matrix";
import {
  isProjectSocialProvider,
  PROJECT_SOCIAL_PROVIDERS,
  requireOwnTikTokAppAllowed,
  requireSocialProviderEnabled,
  socialProviderWorkspace,
} from "./social-providers";

describe("isProjectSocialProvider", () => {
  it("accepts every configured Social provider", () => {
    for (const provider of Object.keys(PROJECT_SOCIAL_PROVIDERS)) {
      expect(isProjectSocialProvider(provider)).toBe(true);
    }
  });

  it.each(["twitter", "Twitter", "x ", "", "threads"])(
    "rejects %s",
    (provider) => {
      expect(isProjectSocialProvider(provider)).toBe(false);
    },
  );
});

afterEach(() => vi.unstubAllEnvs());

const utxoWorkspace = "03d70dc0-f302-45d5-a161-86beb31d2448";
const project = (slug: string | null, id: string) => ({
  workspace: { id, organization: slug ? { slug } : null },
});

it.each([
  ["utxo", utxoWorkspace],
  ["other", "other-workspace"],
  [null, "personal"],
] as const)(
  "opens TikTok to workspace %s (%s) once Core holds a Zernio key",
  (slug, id) => {
    vi.stubEnv("ZERNIO_API_KEY", "");
    expect(socialProviderWorkspace(slug, id).tiktokEnabled).toBe(false);
    expect(() =>
      requireSocialProviderEnabled("tiktok", project(slug, id)),
    ).toThrow(/coming soon/);

    vi.stubEnv("ZERNIO_API_KEY", "zernio-key");
    expect(socialProviderWorkspace(slug, id).tiktokEnabled).toBe(true);
    expect(() =>
      requireSocialProviderEnabled("tiktok", project(slug, id)),
    ).not.toThrow();
  },
);

it("opens TikTok to an eval lane's stand-in account without a Zernio key", () => {
  vi.stubEnv("ZERNIO_API_KEY", "");
  expect(socialProviderWorkspace("sokosumi-evals-3", "w").tiktokEnabled).toBe(
    true,
  );
  expect(
    socialProviderWorkspace("sokosumi-evals-3-copy", "w").tiktokEnabled,
  ).toBe(false);
});

describe("our own TikTok app acts only on the production deployment", () => {
  const own = (slug: string | null, id: string) => () =>
    requireOwnTikTokAppAllowed(project(slug, id));

  it.each(DEPLOYMENT_MATRIX)(
    "for utxo's workspace: %s / %s",
    (deployment, network) => {
      vi.stubEnv("VERCEL_ENV", deployment);
      vi.stubEnv("NETWORK", network);
      if (deployment === "production")
        expect(own("utxo", utxoWorkspace)).not.toThrow();
      else expect(own("utxo", utxoWorkspace)).toThrow(/no longer supported/);
    },
  );

  it.each([
    ["utxo", "other-workspace"],
    ["other", utxoWorkspace],
    [null, "personal"],
  ] as const)(
    "refuses every other workspace, even on production: %s (%s)",
    (slug, id) => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("NETWORK", "Mainnet");
      expect(own(slug, id)).toThrow(/no longer supported/);
    },
  );

  it("refuses a preview configured for Mainnet", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NETWORK", "Mainnet");
    vi.stubEnv("ZERNIO_API_KEY", "zernio-key");
    expect(own("utxo", utxoWorkspace)).toThrow(/no longer supported/);
  });

  it("allows production without a NETWORK value", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NETWORK", undefined);
    expect(own("utxo", utxoWorkspace)).not.toThrow();
  });
});
