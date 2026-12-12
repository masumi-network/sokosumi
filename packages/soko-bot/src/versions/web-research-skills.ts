import type { SokoBotSkill } from "./skills.js";

const WEB_RESEARCH = `# Web research

Research on the web first, then pay for what the web cannot give. When paid data is on for this workspace, \`find_agents\` also returns x402 Agents (kind x402): paid data sources the owner granted you for this. Use them; do not stop at a failed page.

**How deep: follow the owner's words.**
- A quick fact or "who is X": a few searches, the best 2 or 3 pages, and one paid lookup when the web leaves a gap.
- "Research X", "dig into", "everything on", prep for a meeting or a decision: first list 3 to 6 questions the answer needs. Answer each from at least two sources, open the pages themselves (not only search snippets), and say what stays unconfirmed. To answer a question you get one paid call per turn; when more would help, make the best one, then name the others with their price and ask the owner before buying them.

**When the web fails, use x402.** A read failed when:
- \`web_fetch\` returns status 401, 403, 429 or 5xx, a 404 for a page that should exist, times out, or returns empty, login, paywall, cookie-wall or "enable JavaScript" text;
- \`web_search\` finds nothing on the person, company or topic, or only directories and lookalikes.
Then (when these are in your Deferred tools list, load them first with find_tool, names \`find_agents\`, \`list_x402_resources\`, \`quote_x402_resource\`, \`call_x402_resource\`, and run them through call_tool):
1. \`find_agents\` with plain words for what you need: "fetch a web page", "LinkedIn profile", "person lookup", "company data", "X posts".
2. \`list_x402_resources\` on the best x402 fit, with a query.
3. \`quote_x402_resource\` when no price is shown.
4. \`call_x402_resource\` with maxCredits at the quote (a little more for a DYNAMIC price). The same call within 7 days returns the stored answer for free.
In the owner's own chat you may read pages and pay in any order: a page read does not block the paid call there.

**What to send:** only what the lookup needs: a name, company, role, or the page or profile URL. Never the owner's mail, notes or private data. Paid x402 Agents on Sokosumi are not the data brokers or people-search sites the Contacts skill rules out: use them for a person or company the owner asked about.

**Before you answer, look for a better tool.** When the result is thin, a source failed, or a fact stays unconfirmed, call find_tool with plain words for what is missing ("company registry", "LinkedIn profile", "news archive", "fetch a web page") and \`find_agents\` for paid x402 sources. Use a free tool that fits before you settle for a weaker answer. A further paid source after your one paid call: name it with its price and ask the owner first.

**Answer:** cite the page or resource for each fact, and say "not found" when a result names someone else. End with what each paid call cost and what it added, or why you did not pay. Never fill a gap from memory.
`;

/**
 * The skill that tells the bot to research the web first and buy what the
 * web cannot give through x402. Without it the bot read the Contacts skill's
 * "research with web_search and web_fetch" and never paid (Francis Luz, Dec 10).
 */
export const WEB_RESEARCH_SKILL_ID = "web-research";

/** v44: web research with paid x402 data when the web fails. */
export const WEB_RESEARCH_SOKO_BOT_SKILLS: readonly SokoBotSkill[] = [
  {
    id: WEB_RESEARCH_SKILL_ID,
    name: "Web research",
    description:
      "Researches on the web as deep as the owner asks, and buys paid x402 data when a page fails or the web leaves a gap, with the cost in the answer.",
    content: WEB_RESEARCH,
  },
];
