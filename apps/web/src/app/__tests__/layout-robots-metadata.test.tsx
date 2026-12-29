import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({
  Inter: () => ({ className: "inter", variable: "--font-inter" }),
}));

import { generateMetadata } from "../layout";

describe("root layout robots metadata", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["Mainnet", "Preprod"])("keeps %s out of search", (network) => {
    vi.stubEnv("NETWORK", network);
    vi.stubEnv("NEXT_PUBLIC_NETWORK", network);

    expect(generateMetadata().robots).toEqual({ index: false, follow: false });
  });
});
