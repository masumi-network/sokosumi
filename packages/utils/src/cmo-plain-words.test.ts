import { describe, expect, it } from "vitest";

import {
  CMO_STANDARD_PILLARS,
  cmoJargonIn,
  cmoNonStandardPillarProblems,
  cmoPlainWordsLine,
  extractCmoResearchIds,
  stripCmoInternalIds,
} from "./cmo-plain-words";

const terms = (text: string) => cmoJargonIn(text).map(({ term }) => term);

describe("cmoJargonIn", () => {
  it("finds what NMKR's owner could not follow", () => {
    expect(
      terms("More qualified teams starting their first Studio project"),
    ).toEqual(["qualified"]);
    expect(terms("Launch content impressions")).toEqual(["impressions"]);
    expect(terms("Leads work out which steps they can hand off.")).toEqual([
      "leads",
    ]);
    expect(terms("Free-account offer for leads with a pilot brief")).toEqual([
      "leads",
    ]);
    expect(terms("Watch the CTR and engagement rate")).toEqual([
      "engagement",
      "CTR",
    ]);
  });

  it("leaves plain words and job titles alone", () => {
    expect(terms("Project leads open a free NMKR Studio account")).toEqual([]);
    expect(terms("More intro calls from operations leads")).toEqual([]);
    expect(terms("This leads to more orders")).toEqual([]);
    expect(terms("People who opened a Studio account")).toEqual([]);
  });

  it("lists every word with its plain version for Cuso's rules", () => {
    expect(cmoPlainWordsLine()).toContain(
      '"cadence" → how often; "ICP" → your best buyer',
    );
  });
});

describe("stripCmoInternalIds & extractCmoResearchIds", () => {
  it("extracts deduped industry research ids without matching product terms like i18n", () => {
    expect(
      extractCmoResearchIds(
        "Use i18 and i112 (also i18) for i18n and iOS launch checklists.",
      ),
    ).toEqual(["i18", "i112"]);
  });

  it.each([
    [
      "Use i30 to animate a gateway comparison: can the sandbox take a test buyer from wallet to payment?",
      "Animate a gateway comparison: can the sandbox take a test buyer from wallet to payment?",
    ],
    [
      "Use i95 for a split image showing an updated token record beside a wallet view.",
      "A split image showing an updated token record beside a wallet view.",
    ],
    [
      "Use i11 in a chain shortlist graphic for drop operators.",
      "A chain shortlist graphic for drop operators.",
    ],
    [
      "Use i12's 8.18% conversion benchmark as a prompt, not a target.",
      "Use the 8.18% conversion benchmark as a prompt, not a target.",
    ],
    [
      "Build on i62 with a checklist for comparing chains.",
      "A checklist for comparing chains.",
    ],
    [
      "Turn i21 into a handoff question for Google Ads.",
      "A handoff question for Google Ads.",
    ],
    [
      "Make an X decision card from i23: change course when new evidence warrants it.",
      "Make an X decision card: change course when new evidence warrants it.",
    ],
    [
      "Animate two bars from i16: Arbitrum, Base and Optimism accounted for 79.39%.",
      "Animate two bars: Arbitrum, Base and Optimism accounted for 79.39%.",
    ],
    [
      "Reply to a question about rising Google Ads click costs with i17: median costs rose 15.8%.",
      "Reply to a question about rising Google Ads click costs: median costs rose 15.8%.",
    ],
    [
      "To camera, explain how i112 found fragile off-chain storage in a study of over 16 million NFTs.",
      "To camera, explain how recent research found fragile off-chain storage in a study of over 16 million NFTs.",
    ],
    [
      "Cite i71's 547 failed transactions in the comparison sheet.",
      "Cite the 547 failed transactions in the comparison sheet.",
    ],
    [
      "Shared Dec 9 clip 1 with tt1209 and dec09-ig-r1: use only cleared cards to show the brand rules.",
      "Use only cleared cards to show the brand rules.",
    ],
    [
      "Reuse yt1209 unchanged: Dela Gothic One, PP Mori, black, white and Iris.",
      "Reuse the shared clip unchanged: Dela Gothic One, PP Mori, black, white and Iris.",
    ],
    [
      "Reuse the cleared vertical footage from yt1209 unchanged, with a saveable caption.",
      "Reuse the cleared vertical footage unchanged, with a saveable caption.",
    ],
    [
      "Separate project setup from confirmed delivery (i3, i7, i11).",
      "Separate project setup from confirmed delivery.",
    ],
    [
      "Budget what a launch costs and keeps (i5, i8 and i9).",
      "Budget what a launch costs and keeps.",
    ],
    [
      "Plan for wallet setup, purchase approval and recovery (i2, i6, and i10).",
      "Plan for wallet setup, purchase approval and recovery.",
    ],
    [
      "Weigh checkout rules and cash access before selling (i3 & i7).",
      "Weigh checkout rules and cash access before selling.",
    ],
    [
      "Compare enterprise tokenization benchmarks (sources: i3, i7, i11).",
      "Compare enterprise tokenization benchmarks.",
    ],
    [
      "Break down recurring launch blockers [i3, i7] before drop day.",
      "Break down recurring launch blockers before drop day.",
    ],
    [
      "Show how real creator launches avoid bottlenecks citing i3, i7 and i11.",
      "Show how real creator launches avoid bottlenecks.",
    ],
    ["Show real Cardano book sales; i2.", "Show real Cardano book sales."],
    ["Compare launch costs, i4, i9.", "Compare launch costs."],
  ])("cleans leaked internal brief %j into plain English", (raw, expected) => {
    expect(stripCmoInternalIds(raw)).toBe(expected);
  });

  it("leaves normal technical and brand tokens completely untouched", () => {
    const clean =
      "Support i18n, iOS 18, B2B teams, ISO 27001 compliance, and v2.4 release notes.";
    expect(stripCmoInternalIds(clean)).toBe(clean);
  });
});

describe("cmoNonStandardPillarProblems", () => {
  it("flags invented English pillar names and duplicate standard pillars, while allowing German translations", () => {
    expect(
      cmoNonStandardPillarProblems(
        CMO_STANDARD_PILLARS.slice(0, 4).map((name) => ({ name })),
        "English",
      ),
    ).toEqual([]);

    const custom = cmoNonStandardPillarProblems(
      [
        { name: "Education" },
        { name: "One URL Later" },
        { name: "The Founder's Call" },
      ],
      "English",
    );
    expect(custom).toHaveLength(1);
    expect(custom[0]).toContain("One URL Later");
    expect(custom[0]).toContain("The Founder's Call");

    const dup = cmoNonStandardPillarProblems(
      [{ name: "Education" }, { name: "education" }, { name: "Product" }],
      undefined,
    );
    expect(dup).toHaveLength(1);
    expect(dup[0]).toContain("duplicate standard pillars");

    expect(
      cmoNonStandardPillarProblems(
        [{ name: "Bildung" }, { name: "Produkt" }, { name: "Kundenbeweise" }],
        "German",
      ),
    ).toEqual([]);
  });
});
