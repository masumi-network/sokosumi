import { describe, expect, it } from "vitest";
import {
  cmoIsProductSlot,
  cmoMainTopicsLine,
  cmoTopicProblem,
  cmoTopicScope,
} from "./cmo-main-topics";

// A December 2026 month for an NFT minting platform: 34 of 181 planned posts
// had nothing to do with its field.
const scope = cmoTopicScope({
  businessName: "NMKR",
  brain: {
    products: [
      "NMKR Studio: no-code NFT minting and drops on Cardano",
      "NMKR Pay - card checkout for NFT sales",
    ],
    offers: [
      {
        name: "Free Studio account",
        what: "Mint and test a project before paying",
        price: "Free",
      },
    ] as never,
  },
  mainTopics: [
    {
      name: "NFTs",
      variants: ["NFT", "non-fungible token", "digital collectible"],
    },
    { name: "Cardano", variants: ["ADA"] },
    { name: "Midnight", variants: ["Midnight network"] },
  ],
});

const text = (entry: { title: string; brief: string }) =>
  `${entry.title} ${entry.brief}`;

const dndProduct = {
  pillar: "Product",
  approach: "educational",
  topic: "product",
  title: "Show what counts toward free shipping",
  brief:
    "Your cart can clear $65 and still owe shipping. D&D Beyond's digital novels don't count toward its free shipping offer. If you sell digital and physical items together, show what counts next to each item, before buyers pay.",
};
const cardanoLaunchStory = {
  pillar: "Education",
  approach: "educational",
  topic: "Cardano",
  title: "How a Cardano artist sold out 500 pieces",
  brief:
    "A painter announced the drop two weeks ahead, opened an allowlist and sold out in an hour on Cardano.",
};
const studioMinting = {
  pillar: "Product",
  approach: "product-led",
  topic: "product",
  title: "Mint a collection without code",
  brief:
    "Upload artwork to NMKR Studio, set royalties and mint the whole collection in one pass.",
};

describe("cmoTopicProblem", () => {
  it("fails a Product post that names none of the business's products", () => {
    expect(cmoTopicProblem(dndProduct, text(dndProduct), scope)).toMatch(
      /^A Product post is fully about NMKR's own products or offers/,
    );
  });

  it("passes a Cardano creator launch story on Education", () => {
    expect(
      cmoTopicProblem(cardanoLaunchStory, text(cardanoLaunchStory), scope),
    ).toBeNull();
  });

  it("passes a Studio minting Product post", () => {
    expect(
      cmoTopicProblem(studioMinting, text(studioMinting), scope),
    ).toBeNull();
  });

  it.each([
    ["4pm Pacific is not a time", "Write launch times with a time zone."],
    [
      "Card checkout adds three support cases",
      "Every card payment brings refunds, disputes and failed charges.",
    ],
    [
      "3D Secure shifts liability, not reports",
      "Strong customer authentication moves fraud liability to the issuer.",
    ],
  ])("fails an Education post off the main topics: %s", (title, brief) => {
    expect(
      cmoTopicProblem(
        { pillar: "Education", approach: "educational" },
        `${title} ${brief}`,
        scope,
      ),
    ).toMatch(/^Off topic: it names none of NMKR's main topics/);
  });

  it("passes another post that names a variant, a plural or the business", () => {
    const education = { pillar: "Education", approach: "educational" };
    expect(
      cmoTopicProblem(
        education,
        "Why digital collectibles need provenance",
        scope,
      ),
    ).toBeNull();
    expect(
      cmoTopicProblem(education, "Three NFT drops that sold out", scope),
    ).toBeNull();
    expect(
      cmoTopicProblem(education, "What we learned shipping NMKR", scope),
    ).toBeNull();
  });

  it("names an offer as the product", () => {
    expect(
      cmoTopicProblem(
        { pillar: "Promotional", approach: "promotional" },
        "Start on a free Studio account today",
        scope,
      ),
    ).toBeNull();
  });

  it("holds only the product rule when the research has no main topics", () => {
    const bare = cmoTopicScope({
      businessName: "NMKR",
      brain: null,
      mainTopics: null,
    });
    expect(
      cmoTopicProblem(
        { pillar: "Education" },
        "4pm Pacific is not a time",
        bare,
      ),
    ).toBeNull();
    expect(cmoTopicProblem(dndProduct, text(dndProduct), bare)).not.toBeNull();
  });
});

describe("cmoIsProductSlot", () => {
  it("reads the Product pillar in other languages, product approaches and the product topic", () => {
    expect(cmoIsProductSlot({ pillar: "Produkt" })).toBe(true);
    expect(cmoIsProductSlot({ approach: "product-led" })).toBe(true);
    expect(cmoIsProductSlot({ approach: "promotional" })).toBe(true);
    expect(cmoIsProductSlot({ topic: "Product" })).toBe(true);
    expect(
      cmoIsProductSlot({ pillar: "Education", approach: "educational" }),
    ).toBe(false);
  });
});

describe("cmoTopicScope", () => {
  it("takes product names from the Brand Brain's product lines and offers", () => {
    expect(scope.brandNames).toEqual([
      "NMKR",
      "NMKR Studio",
      "NMKR Pay",
      "Free Studio account",
    ]);
    expect(cmoMainTopicsLine(scope.mainTopics)).toBe(
      "NFTs (NFT, non-fungible token, digital collectible); Cardano (ADA); Midnight (Midnight network)",
    );
  });
});
