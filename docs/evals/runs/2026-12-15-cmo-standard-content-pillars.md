# CMO standard content pillars, 15 December 2026

## Goal

Align Cuso's 30-day strategy content pillars with standard marketing pillar roles (Educational / Buyer Playbook, Product-Led / Craft in Action, Social Proof & Behind the Scenes, and Point of View & Relatable Pain) so strategies stop drifting into narrow micro-topics, waitlist/signup FAQs, UI file-upload tutorials, or delegation-boundary reassurance lines.

## Observed production baselines (before)

| Business | Production baseline pillars                                                                        | Issues observed                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| CMO.XYZ  | One URL Later (40%), Before You Boost (20%), The Founder's Call (25%), Inside the Waitlist (15%)   | 15% waitlist signup FAQ; 25% delegation-boundary reassurance; narrow pre-boost ad tip; header mix shares mismatched bar shares |
| NMKR.io  | The Mint Bill (20%), Collection on Screen (35%), What They Shipped (30%), Supply Before Hype (15%) | 20% single fee-math tip; 35% file-upload tutorial step; 15% single drop-size tip (only What They Shipped was strong)           |

## Five-company live local benchmark (Round 1 -> Round 2)

Every company ran a live website crawl (`preCrawlCmoSiteDigest`), fresh Brand Brain generation (`brandBrainSchema` on `openai/gpt-6.2-sol`), grounded buyer-world industry research, Stage 1 Strategist + Stage 2 Critic (`generateCmoStrategyMemo`), Stage 3 Compiler (`cmo-v40` system prompt), and Stage 4 live pillar fact reviewer (`cmoTopicPillarFacts` for B2B/software, `cmoPillarFacts` for consumer/DTC).

### Round 1 (before 40% share cap, delegation-boundary ban, and POV/culture evidence fix)

| Business        | Round 1 pillars                                                                                         | Reviewer problems | Findings that drove Round 2                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------- | ----------------: | -------------------------------------------------------------------------------------------------------- |
| CMO.XYZ         | From Site to Week (50%), Still on You (25%), After the Click (25%)                                      |                 0 | Still on You remained a delegation-boundary reassurance disguised as POV; 50% dumped into one pillar     |
| NMKR.io         | Your Site Sells (40%), What Actually Shipped (30%), After the Mint (30%)                                |                 0 | Strong improvement; room for a 4th distinct POV role                                                     |
| Linear          | Before It Slips (25%), Plan Meets Pull Request (35%), What Teams Changed (30%), Closed Isn't Done (10%) |                 1 | Reviewer penalized Closed Isn't Done (strong 10% POV pillar) for 2 vs 3 literal facts                    |
| Fellow Products | Let Aiden Pour (50%), Before the Pour (25%), Coffee Has Plans (25%)                                     |                 1 | 50% locked to one SKU; brand reviewer penalized entertainment/culture pillar for 0 literal product facts |
| Cal.com         | Who Gets Booked (50%), Past One Team (25%), Before You Share (25%)                                      |                 0 | 50% dumped into one pillar; Before You Share sounded like a pre-send checklist                           |

### Round 2 (final shipped rules)

| Business        | Archetype      | Final pillars (role and share)                                                                                                                                | Content mix alignment |                                                                                                 Reviewer problems |
| --------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------: |
| CMO.XYZ         | B2B SaaS       | The Seven-Day Desk (product-led 40%), Read the Work (social-proof 20%), Read the Numbers (educational 20%), The Second Shift (thought-leadership 20%)         | 40 / 20 / 20 / 20     |                                                                                                                 0 |
| NMKR.io         | Web3 / SaaS    | Your Site Sells (product-led 35%), What Actually Shipped (social-proof 30%), Read the Asset (educational 20%), Minted Isn't Finished (thought-leadership 15%) | 35 / 30 / 20 / 15     |                                                                                                                 0 |
| Linear          | B2B SaaS       | From Plan to PR (product-led 30%), The Switch Record (social-proof 30%), Keep What Matters (educational 20%), The Board Says Green (thought-leadership 20%)   | 30 / 30 / 20 / 20     |                                                                                                                 0 |
| Fellow Products | Consumer / DTC | Hands Off the Pour (product-led 40%), Match the Method (educational 30%), Brew for Tuesday (thought-leadership 30%)                                           | 40 / 30 / 30          |                                                                                                                 0 |
| Cal.com         | PLG / Dev SaaS | One Link Live (product-led 33%), Teams on Record (social-proof 25%), The Guest Side (educational 25%), The Calendar Tax (thought-leadership 17%)              | 33 / 25 / 25 / 17     | 1 (legitimate guest-experience overlap between The Guest Side and One Link Live caught for automatic Core repair) |

## Summary of verified gains

- Eliminated waitlist/signup FAQs, delegation-boundary reassurance lines, fee-math micro-topics, UI upload steps, and 50%+ single-pillar dumps across all five live companies.
- All five companies covered 3 to 4 distinct standard content-pillar roles aligned 1-to-1 with `strategy.mix`, with every pillar capped at 40% share or less.
- Fixed POV and culture/entertainment evidence matching in `cmoPillarFacts` and `cmoTopicPillarFacts` so strong POV and DTC brand-culture columns pass review without being pushed back into literal product FAQs.
- Added `reassurance` detection to `cmoTopicPillarFacts` and `supportChecklist` detection to `cmoPillarFacts` (deduplicated in `cmoPillarFactProblems`).
