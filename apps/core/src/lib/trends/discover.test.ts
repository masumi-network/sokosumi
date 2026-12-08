import { describe, expect, it, vi } from "vitest";
import {
  buildTrendProfileUrl,
  discoverNicheTrendAccounts,
  extractProfileCandidateFromUrl,
} from "./discover.js";

describe("extractProfileCandidateFromUrl", () => {
  it("extracts valid profiles across supported social platforms", () => {
    expect(
      extractProfileCandidateFromUrl("https://x.com/CardanoNFTs/status/12345"),
    ).toEqual({
      platform: "x",
      canonicalHandle: "cardanonfts",
      profileUrl: "https://x.com/cardanonfts",
    });

    expect(
      extractProfileCandidateFromUrl("https://www.youtube.com/@CoinBureau"),
    ).toEqual({
      platform: "youtube",
      canonicalHandle: "coinbureau",
      profileUrl: "https://www.youtube.com/@coinbureau",
    });

    expect(
      extractProfileCandidateFromUrl(
        "https://www.youtube.com/channel/UCqK_GSMbpiV8spgD3ZGloSw",
      ),
    ).toEqual({
      platform: "youtube",
      canonicalHandle: "UCqK_GSMbpiV8spgD3ZGloSw",
      profileUrl: "https://www.youtube.com/channel/UCqK_GSMbpiV8spgD3ZGloSw",
    });

    expect(
      extractProfileCandidateFromUrl(
        "https://www.tiktok.com/@web3builder/video/99",
      ),
    ).toEqual({
      platform: "tiktok",
      canonicalHandle: "web3builder",
      profileUrl: "https://www.tiktok.com/@web3builder",
    });

    expect(
      extractProfileCandidateFromUrl(
        "https://www.linkedin.com/in/jane-founder/",
      ),
    ).toEqual({
      platform: "linkedin",
      canonicalHandle: "in/jane-founder",
      profileUrl: "https://www.linkedin.com/in/jane-founder",
    });

    expect(
      extractProfileCandidateFromUrl("https://www.instagram.com/designjoy/"),
    ).toEqual({
      platform: "instagram",
      canonicalHandle: "designjoy",
      profileUrl: "https://www.instagram.com/designjoy/",
    });
  });

  it("rejects non-profile paths, generic platform handles, and unrelated hosts", () => {
    expect(
      extractProfileCandidateFromUrl("https://www.youtube.com/watch?v=abc"),
    ).toBeNull();
    expect(extractProfileCandidateFromUrl("https://x.com/explore")).toBeNull();
    expect(extractProfileCandidateFromUrl("https://x.com/x")).toBeNull();
    expect(
      extractProfileCandidateFromUrl("https://www.instagram.com/p/C12345/"),
    ).toBeNull();
    expect(
      extractProfileCandidateFromUrl("https://www.linkedin.com/feed/"),
    ).toBeNull();
    expect(
      extractProfileCandidateFromUrl("https://www.tiktok.com/discover"),
    ).toBeNull();
    expect(
      extractProfileCandidateFromUrl("https://example.com/about"),
    ).toBeNull();
  });
});

describe("buildTrendProfileUrl", () => {
  it("builds canonical URLs for each discoverable platform", () => {
    expect(buildTrendProfileUrl("x", "builder")).toBe("https://x.com/builder");
    expect(buildTrendProfileUrl("youtube", "creator")).toBe(
      "https://www.youtube.com/@creator",
    );
    expect(buildTrendProfileUrl("youtube", "UCqK_GSMbpiV8spgD3ZGloSw")).toBe(
      "https://www.youtube.com/channel/UCqK_GSMbpiV8spgD3ZGloSw",
    );
    expect(buildTrendProfileUrl("linkedin", "company/acme")).toBe(
      "https://www.linkedin.com/company/acme",
    );
  });
});

describe("discoverNicheTrendAccounts", () => {
  it("returns empty when Exa is not configured or maxAccounts is zero", async () => {
    const search = vi.fn();
    const ask = vi.fn();

    await expect(
      discoverNicheTrendAccounts(
        {
          projectId: "proj-1",
          businessName: "NMKR",
          websiteUrl: "https://www.nmkr.io",
          brandText: "Cardano NFT minting and tokenization API infrastructure",
          gtmModel: "devtool",
          platforms: ["x", "youtube", "instagram", "tiktok"],
          nicheLabels: ["APIs, SDKs, databases, and engineering platforms"],
          skipHandleKeys: new Set(),
          maxAccounts: 8,
        },
        { search, ask, isExaConfigured: () => false },
      ),
    ).resolves.toEqual([]);
    expect(search).not.toHaveBeenCalled();

    await expect(
      discoverNicheTrendAccounts(
        {
          projectId: "proj-1",
          businessName: "NMKR",
          websiteUrl: "https://www.nmkr.io",
          brandText: "Cardano NFT minting",
          gtmModel: "devtool",
          platforms: ["x", "youtube"],
          nicheLabels: [],
          skipHandleKeys: new Set(),
          maxAccounts: 0,
        },
        { search, ask, isExaConfigured: () => true },
      ),
    ).resolves.toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });

  it("discovers, validates, filters self/skipped handles, and balances accounts across platforms", async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            title: "NMKR Official",
            url: "https://x.com/nmkr",
            passages: ["Own account should be filtered"],
          },
          {
            title: "Cardano Builder",
            url: "https://x.com/CardanoBuilder",
            passages: ["Posts NFT tooling teardowns"],
          },
          {
            title: "Web3 Dev Channel",
            url: "https://www.youtube.com/@Web3DevChannel",
            passages: ["Weekly API tutorials"],
          },
        ],
        costUsd: 0.01,
      })
      .mockResolvedValueOnce({
        results: [
          {
            title: "Top Web3 Creator Accounts",
            url: "https://blog.example.com/top-web3-creators",
            passages: ["Follow @mintingpro on X and @chaincraft on TikTok."],
          },
        ],
        costUsd: 0.01,
      });

    const ask = vi.fn().mockResolvedValue({
      output: {
        accounts: [
          // Self-handle should be rejected even if the model suggests it.
          {
            platform: "x",
            handle: "@nmkr",
            displayName: "NMKR",
            role: "CATEGORY_CREATOR",
          },
          // Already tracked handle should be rejected.
          {
            platform: "x",
            handle: "alreadywatched",
            displayName: "Already Watched",
            role: "CATEGORY_CREATOR",
          },
          // Generic handle should be rejected.
          {
            platform: "x",
            handle: "x",
            displayName: "X",
            role: "CATEGORY_CREATOR",
          },
          // Valid picks across multiple platforms.
          {
            platform: "x",
            handle: "@CardanoBuilder",
            displayName: "Cardano Builder",
            role: "CATEGORY_CREATOR",
          },
          {
            platform: "x",
            handle: "@mintingpro",
            displayName: "Minting Pro",
            role: "CATEGORY_CREATOR",
          },
          {
            platform: "x",
            handle: "@tokenops",
            displayName: "Token Ops",
            role: "COMPETITOR",
          },
          {
            platform: "youtube",
            handle: "@Web3DevChannel",
            displayName: "Web3 Dev Channel",
            role: "CATEGORY_CREATOR",
          },
          {
            platform: "tiktok",
            handle: "@chaincraft",
            displayName: "Chain Craft",
            role: "CATEGORY_CREATOR",
          },
        ],
      },
      costUsd: 0.002,
    });

    const result = await discoverNicheTrendAccounts(
      {
        projectId: "proj-1",
        businessName: "NMKR",
        websiteUrl: "https://www.nmkr.io",
        brandText: "Cardano NFT minting and tokenization API infrastructure",
        gtmModel: "devtool",
        platforms: ["x", "youtube", "tiktok", "meta_ads"],
        nicheLabels: ["APIs, SDKs, databases, and engineering platforms"],
        skipHandleKeys: new Set(["x:alreadywatched"]),
        maxAccounts: 4,
      },
      { search, ask, isExaConfigured: () => true },
    );

    expect(search).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(4);
    // Balanced round-robin across x, youtube, tiktok before taking a second x account.
    expect(result.map((a) => `${a.platform}:${a.canonicalHandle}`)).toEqual([
      "x:cardanobuilder",
      "youtube:web3devchannel",
      "tiktok:chaincraft",
      "x:mintingpro",
    ]);
  });

  it("falls back to direct Exa profile URLs when the model call throws", async () => {
    const search = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            title: "Creator One",
            url: "https://x.com/creatorone",
            passages: ["Posts growth threads"],
          },
          {
            title: "Creator Two",
            url: "https://www.youtube.com/@creatortwo",
            passages: ["Posts product walkthroughs"],
          },
        ],
        costUsd: 0.01,
      })
      .mockResolvedValueOnce({ results: [], costUsd: 0.01 });

    const ask = vi.fn().mockRejectedValue(new Error("AI gateway timeout"));

    const result = await discoverNicheTrendAccounts(
      {
        projectId: "proj-1",
        businessName: "Acme",
        websiteUrl: "https://acme.example",
        brandText: "Workflow automation software for SaaS teams",
        gtmModel: "plg_saas",
        platforms: ["x", "youtube"],
        nicheLabels: ["Self-serve workflow and productivity software"],
        skipHandleKeys: new Set(),
        maxAccounts: 5,
      },
      { search, ask, isExaConfigured: () => true },
    );

    expect(result.map((a) => `${a.platform}:${a.canonicalHandle}`)).toEqual([
      "x:creatorone",
      "youtube:creatortwo",
    ]);
  });
});
