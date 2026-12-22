import { META_ADS_OFFERED } from "@sokosumi/utils";
import { VIEW_PATHS, type View } from "./views";

/** The page the owner writes from, as Cuso is told it with their message. */
export interface PageContext {
  title: string;
  path: string;
  summary: string;
}

/**
 * Each page by the name the owner sees, and what is on it, so "this" and
 * "here" in a message mean that page. The chat page names none: the chat is
 * all that is on it.
 */
const PAGES: Record<Exclude<View, "chat">, [string, string]> = {
  today: [
    "Today",
    "this month's progress, this week's posts by day, and what needs the owner.",
  ],
  strategy: [
    "Strategy",
    "the marketing strategy: who it is for, the pillars and the plan for the month.",
  ],
  calendar: [
    "Calendar",
    "the month's posts by day, each opening its draft, its time and its approval; a TikTok has Post to TikTok instead.",
  ],
  seo: [
    "SEO",
    "the site's search audit: how it ranks, its searches and the fixes to make.",
  ],
  newsletter: ["Newsletter", "the newsletter: its issues and its subscribers."],
  results: [
    "Results",
    "how the posts and channels did: reach, engagement and what worked best.",
  ],
  competitors: [
    "Competitors",
    "the competitors Cuso watches and what they changed lately.",
  ],
  trends: ["What's working", "breakout posts in the market and why they work."],
  brain: [
    "Brand Brain",
    "what Cuso knows about the business: its brand, voice, audience and offers.",
  ],
  channels: [
    "Channels",
    META_ADS_OFFERED
      ? "social channels, managed Google ads and the Meta ad connection."
      : "social channels and managed Google ads.",
  ],
  settings: ["Settings", "the account, the plan, credits and preferences."],
  ads: [
    "Ads",
    META_ADS_OFFERED
      ? "Google Search and Meta drafts, campaigns and their results."
      : "Google Search drafts, campaigns and their results.",
  ],
  budget: [
    "Ad budget",
    "the monthly ad budget and changes awaiting strategy approval.",
  ],
  pictures: ["Generated content", "pictures for posts and ads Cuso made."],
};

export function pageContext(view: View): PageContext | null {
  if (view === "chat") return null;
  const [title, summary] = PAGES[view];
  return { title, path: VIEW_PATHS[view], summary };
}
