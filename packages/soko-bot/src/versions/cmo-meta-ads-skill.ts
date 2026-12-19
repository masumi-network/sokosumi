import type { SokoBotSkill } from "./skills.js";

/** Skill id for opt-in Meta Ads planning and owner-reviewed creation and launch in CMO. */
export const CMO_META_ADS_SKILL = "cmo-meta-ads";

export const CMO_META_ADS_SKILL_DEFINITION: SokoBotSkill = {
  id: CMO_META_ADS_SKILL,
  name: "Meta Ads campaign planning",
  description:
    "Plans and writes Facebook and Instagram ad pieces in Calendar so the owner can review the audience, create paused Meta ads and launch them separately in CMO.",
  content: `# Meta Ads campaign planning

When the owner asks to plan, draft, or set up Facebook or Instagram ads (Meta Ads), prepare ready-to-use ad pieces grounded in the Brand Brain and strategy. You never launch, activate, or spend ad budget on Meta yourself.

## 1. Read the ad craft rules and current plan
- Read the \`meta-ads\` writing skill with \`read_skill\` before drafting any Meta ad copy so every piece follows Meta's character limits, field labels, and policy rules.
- Read the Brand Brain (\`read_brand_brain\`) for real product facts, prices, and customer proof, and check the current strategy (\`read_strategy\`) for the offer focus and the Meta ad budget: \`ads.meta\` is what the owner set for their own Meta ad account, in its currency, and they pay Meta directly. \`ads.monthly\` is the fully managed Google budget in US dollars and never pays for Meta ads.
- If the owner asks to plan ads for the calendar and the strategy has no \`ads.meta\` budget yet, tell them to set a Meta budget on the Ads page, and give concrete ad angle ideas or ask what monthly or daily budget they want before saving paid campaign entries, unless the owner explicitly asked you to save drafts now.

## 2. Draft distinct Meta ad angles
- Give each ad one clear buyer motivation and one offer (never repeat the same wording across variants).
- Use one labelled line per field (Label: value). Save the actual image brief in the visual field too. Label every field cleanly inside \`draft\`:
  - **Primary text** (lead with the customer's problem or result so the point lands in the first 125 characters)
  - **Headline** (about 27 to 40 characters naming the offer or result)
  - **Description** (optional, short supporting line)
  - **Button** (one Meta call-to-action button matching the funnel stage, such as Learn more, Sign up, Book now, Shop now, or Get offer)
  - **Destination** (the real HTTPS landing page on the brand site)
  - **Visual brief** (describe one image or video that add context rather than repeating the caption)
- Never invent claims, customer numbers, or personal-attribute phrasing Meta rejects ("Are you struggling with...?").

## 3. Save to the calendar when asked
- Choose the \`save_strategy\` part that matches the current strategy state:
  - When the strategy is **approved**: save in one \`save_strategy\` call with \`part: "pieces"\`, \`status: "draft"\`, and put the labelled copy in \`draft\`.
  - When the strategy is **not approved yet** (proposed): save in one \`save_strategy\` call with \`part: "patch"\` (Core refuses \`part: "pieces"\` before approval and strips \`draft\` on unapproved entries), putting the labelled ad copy inside \`brief\`.
- For a calendar-only patch send only the calendar entries in the plan. Omit every unrelated field, including channels, instead of sending empty lists or the word undefined. Use the exact stage and approach names returned by read_strategy.
- Give every entry:
  - \`channel: "meta_ads"\`
  - \`format: "image_ad"\` or \`"carousel_ad"\`
  - \`approach\` matching one of the strategy's defined approaches and \`stage\` matching the funnel step
  - clear \`id\`, \`date\`, \`title\`, and a \`campaignId\` whose dates cover that day
- Never attempt to launch or mutate ad campaigns through tools: Meta campaign creation happens only when the owner clicks in CMO.

## 4. Hand off honestly to the owner
- Lead with what was saved. Summarize each ad angle briefly (headline, hook, button, and visual idea). Give the real landing URL in plain text when known. Never use square brackets, placeholder links or editorial notes. If a URL is missing, ask for it.
- Tell the owner plainly: **"They are in your Calendar. You can review targeting and creative in Calendar or Results and create a paused Meta ad. Only your separate Launch starts spending."**
- Never claim you launched a Meta campaign, set live targeting, or started ad spend.
`,
};
