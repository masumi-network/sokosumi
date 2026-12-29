import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { NAV_DESTINATIONS } from "@/app/components/sidebar/components/sidebar-sections";
import { isPathActive } from "@/lib/utils/is-path-active";
import {
  mobileTabPath,
  resolveMobileAppBackTarget,
  shouldShowMobileBottomNav,
} from "./mobile-app-chrome";

const HOME = "/chat";
const TASKS = "/tasks";
const CHATS = "/chat/rooms";
const PROJECTS = "/projects";
const MENU = "/you";

/**
 * Every page of the app on a phone: does the bar show, which tab is lit, where
 * does Back lead (null: a tab, no Back). A new page fails until it is added.
 * Show the bar on a list or section, hide it on one record or an editor.
 */
const PAGES: Record<
  string,
  [bar: "bar" | "no bar", tab: string, back: string | null]
> = {
  "/account": ["bar", MENU, "/you"],
  "/account/design-md/edit": ["no bar", MENU, "/account"],
  "/account/notifications": ["bar", MENU, "/you"],
  "/admin": ["bar", MENU, "/you"],
  "/admin/ad-evals": ["bar", MENU, "/admin"],
  "/admin/agents": ["bar", MENU, "/admin"],
  "/admin/agents/[agentId]": ["no bar", MENU, "/admin/agents"],
  "/admin/badge-campaigns": ["bar", MENU, "/admin"],
  "/admin/cmo-review": ["bar", MENU, "/admin"],
  "/admin/cmo-spend": ["bar", MENU, "/admin"],
  "/admin/cmo-video-formats": ["bar", MENU, "/admin"],
  "/admin/cmo-waitlist": ["bar", MENU, "/admin"],
  "/admin/coworkers": ["bar", MENU, "/admin"],
  "/admin/coworkers/[id]": ["no bar", MENU, "/admin/coworkers"],
  "/admin/design-system": ["bar", MENU, "/admin"],
  "/admin/enterprise-contracts": ["bar", MENU, "/admin"],
  "/admin/enterprise-contracts/[id]": [
    "no bar",
    MENU,
    "/admin/enterprise-contracts",
  ],
  "/admin/enterprise-contracts/[id]/edit": [
    "no bar",
    MENU,
    "/admin/enterprise-contracts/[id]",
  ],
  "/admin/enterprise-contracts/new": [
    "no bar",
    MENU,
    "/admin/enterprise-contracts",
  ],
  "/admin/evals": ["bar", MENU, "/admin"],
  "/admin/evals/runs/[id]": ["no bar", MENU, "/admin/evals"],
  "/admin/evals/runs/[id]/cases/[caseId]": [
    "no bar",
    MENU,
    "/admin/evals/runs/[id]",
  ],
  "/admin/free-credits": ["bar", MENU, "/admin"],
  "/admin/invoices": ["bar", MENU, "/admin"],
  "/admin/invoices/[invoiceId]": ["no bar", MENU, "/admin/invoices"],
  "/admin/invoices/new": ["no bar", MENU, "/admin/invoices"],
  "/admin/mailboxes": ["bar", MENU, "/admin"],
  "/admin/matched-channels": ["bar", MENU, "/admin"],
  "/admin/matched-channels/[roomId]": [
    "no bar",
    MENU,
    "/admin/matched-channels",
  ],
  "/admin/organizations": ["bar", MENU, "/admin"],
  "/admin/organizations/[slug]": ["no bar", MENU, "/admin/organizations"],
  "/admin/seo-alerts": ["bar", MENU, "/admin"],
  "/admin/seo-impact": ["bar", MENU, "/admin"],
  "/admin/soko-bots": ["bar", MENU, "/admin"],
  "/admin/soko-bots/[id]": ["no bar", MENU, "/admin/soko-bots"],
  "/admin/soko-bots/[id]/advanced": ["no bar", MENU, "/admin/soko-bots/[id]"],
  "/admin/soko-bots/[id]/chat": ["no bar", MENU, "/admin/soko-bots/[id]"],
  "/admin/soko-bots/evaluations": ["bar", MENU, "/admin/soko-bots"],
  "/admin/soko-bots/lab": ["bar", MENU, "/admin/soko-bots"],
  "/admin/soko-bots/versions": ["bar", MENU, "/admin/soko-bots"],
  "/admin/soko-bots/versions/[slug]": [
    "no bar",
    MENU,
    "/admin/soko-bots/versions",
  ],
  "/admin/soko-bots/versions/new": [
    "no bar",
    MENU,
    "/admin/soko-bots/versions",
  ],
  "/admin/tasks": ["bar", MENU, "/admin"],
  "/admin/tasks/[taskId]": ["no bar", MENU, "/admin/tasks"],
  "/admin/users": ["bar", MENU, "/admin"],
  "/admin/users/[id]": ["no bar", MENU, "/admin/users"],
  "/admin/vendors": ["bar", MENU, "/admin"],
  "/admin/vendors/[id]": ["no bar", MENU, "/admin/vendors"],
  "/admin/vendors/new": ["no bar", MENU, "/admin/vendors"],
  "/admin/writing-skills": ["bar", MENU, "/admin"],
  "/admin/x402-payments": ["bar", MENU, "/admin"],
  "/ads": ["bar", MENU, "/you"],
  "/ads/campaigns/[campaignId]": ["no bar", MENU, "/ads"],
  "/ads/campaigns/[campaignId]/edit": [
    "no bar",
    MENU,
    "/ads/campaigns/[campaignId]",
  ],
  "/agents": ["bar", MENU, "/you"],
  "/agents/[agentId]": ["no bar", MENU, "/agents"],
  "/agents/[agentId]/jobs": ["no bar", MENU, "/agents/[agentId]"],
  "/agents/[agentId]/jobs/[jobId]": ["no bar", MENU, "/agents/[agentId]"],
  "/agents/coworkers/[coworkerId]": ["no bar", MENU, "/agents"],
  "/agents/soko-bots/[botId]": ["no bar", MENU, "/agents"],
  "/billing": ["bar", MENU, "/you"],
  "/calendar": ["bar", MENU, "/you"],
  "/calendar/connections": ["bar", MENU, "/you"],
  "/chat": ["bar", HOME, null],
  "/chat/catch-up": ["bar", CHATS, "/chat/rooms"],
  "/chat/catch-up/decisions": ["bar", CHATS, "/chat/rooms"],
  "/chat/catch-up/saved": ["bar", CHATS, "/chat/rooms"],
  "/chat/catch-up/threads": ["bar", CHATS, "/chat/rooms"],
  "/chat/invites/[id]": ["bar", CHATS, "/chat/rooms"],
  "/chat/join/[token]": ["bar", CHATS, "/chat/rooms"],
  "/chat/rooms": ["bar", CHATS, null],
  "/chat/rooms/[roomId]": ["no bar", CHATS, "/chat/rooms"],
  "/company": ["bar", MENU, "/you/company"],
  "/company/data-rooms": ["bar", MENU, "/you/company"],
  "/company/data-rooms/[id]": ["no bar", MENU, "/company/data-rooms"],
  "/company/fundraising": ["bar", MENU, "/you/company"],
  "/company/holidays": ["bar", MENU, "/you/company"],
  "/company/profile": ["bar", MENU, "/you/company"],
  "/company/team": ["bar", MENU, "/you/company"],
  "/competitors": ["bar", MENU, "/you"],
  "/connections": ["bar", MENU, "/you"],
  "/contacts": ["bar", MENU, "/you"],
  "/developer/api-keys": ["bar", MENU, "/you/developer"],
  "/developer/cli": ["bar", MENU, "/you/developer"],
  "/developer/coworkers": ["bar", MENU, "/you/developer"],
  "/developer/coworkers/[id]": ["no bar", MENU, "/developer/coworkers"],
  "/developer/docs": ["bar", MENU, "/you/developer"],
  "/developer/oauth-clients": ["bar", MENU, "/you/developer"],
  "/developer/tasks": ["bar", MENU, "/you/developer"],
  "/developer/tasks/[taskId]": ["no bar", MENU, "/developer/tasks"],
  "/developer/vendors": ["bar", MENU, "/you/developer"],
  "/developer/vendors/[id]": ["no bar", MENU, "/developer/vendors"],
  "/documents/[id]": ["no bar", MENU, "/drive"],
  "/drive": ["bar", MENU, "/you"],
  "/drive/files/[resourceId]": ["no bar", MENU, "/drive"],
  "/fundraising": ["bar", MENU, "/contacts"],
  "/history": ["bar", MENU, "/you"],
  "/mailboxes": ["bar", MENU, "/you"],
  "/mailboxes/[id]": ["bar", MENU, "/you"],
  "/mailboxes/[id]/members": ["no bar", MENU, "/mailboxes/[id]"],
  "/mailboxes/[id]/new": ["no bar", MENU, "/mailboxes/[id]"],
  "/mailboxes/[id]/threads/[threadId]": ["no bar", MENU, "/mailboxes/[id]"],
  "/newsletter": ["bar", MENU, "/you"],
  "/newsletter/analytics": ["bar", MENU, "/you"],
  "/newsletter/calendar": ["bar", MENU, "/you"],
  "/newsletter/issues": ["bar", MENU, "/you"],
  "/newsletter/issues/[issueId]": ["no bar", MENU, "/newsletter/issues"],
  "/newsletter/settings": ["bar", MENU, "/you"],
  "/newsletter/signup-form": ["bar", MENU, "/you"],
  "/newsletter/subscribers": ["bar", MENU, "/you"],
  "/notifications": ["bar", HOME, "/chat"],
  "/omi": ["bar", MENU, "/you"],
  "/organization": ["bar", MENU, "/you"],
  "/organizations/[organizationSlug]": ["bar", MENU, "/you"],
  "/organizations/[organizationSlug]/design-md/edit": [
    "no bar",
    MENU,
    "/organizations/[organizationSlug]",
  ],
  "/personal-assistant": ["bar", MENU, "/you"],
  "/projects": ["bar", PROJECTS, null],
  "/projects/[projectId]": ["no bar", PROJECTS, "/projects"],
  "/projects/[projectId]/bots": ["no bar", PROJECTS, "/projects/[projectId]"],
  "/projects/[projectId]/design-md": [
    "no bar",
    PROJECTS,
    "/projects/[projectId]",
  ],
  "/projects/[projectId]/design-md/edit": [
    "no bar",
    PROJECTS,
    "/projects/[projectId]/design-md",
  ],
  "/projects/[projectId]/edit": ["no bar", PROJECTS, "/projects/[projectId]"],
  "/projects/[projectId]/memory": ["no bar", PROJECTS, "/projects/[projectId]"],
  "/schedules": ["bar", MENU, "/you"],
  "/schedules/[scheduleId]": ["no bar", MENU, "/schedules"],
  "/seo": ["bar", MENU, "/you"],
  "/social": ["bar", MENU, "/you"],
  "/soko-bots/[id]": ["no bar", MENU, "/agents"],
  "/studio": ["bar", MENU, "/you"],
  "/tables": ["bar", MENU, "/you"],
  "/tables/[id]": ["no bar", MENU, "/tables"],
  "/tasks": ["bar", TASKS, null],
  "/tasks/[taskId]": ["no bar", TASKS, "/tasks"],
  "/tasks/[taskId]/edit": ["no bar", TASKS, "/tasks/[taskId]"],
  "/tasks/[taskId]/result": ["no bar", TASKS, "/tasks/[taskId]"],
  "/tasks/archived": ["bar", TASKS, "/tasks"],
  "/tasks/archived/[taskId]": ["no bar", TASKS, "/tasks/archived"],
  "/tiktok-studio": ["bar", MENU, "/you"],
  "/you": ["bar", MENU, null],
  "/you/company": ["bar", MENU, "/you"],
  "/you/developer": ["bar", MENU, "/you"],
  "/you/help": ["bar", MENU, "/you"],
  "/you/legal": ["bar", MENU, "/you"],
};

/** Addresses that only send the reader on to another page. */
const REDIRECTS = [
  "/chat/threads",
  "/developer",
  "/personal-assistant/integrations/return",
  "/personal-assistant/integrations/verify",
  "/projects/[projectId]/newsletter",
  "/projects/[projectId]/newsletter/issues",
  "/projects/[projectId]/newsletter/issues/[issueId]",
  "/projects/[projectId]/newsletter/subscribers",
];

/** Every page folder of the app; parallel slots repeat pages listed anyway. */
function pageRoutes(): string[] {
  const app = path.resolve(import.meta.dirname, "..");
  return readdirSync(app, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep))
    .filter((parts) => parts.at(-1) === "page.tsx")
    .filter((parts) => !parts.some((part) => /^@|^\(\.+\)/.test(part)))
    .map(
      (parts) =>
        `/${parts
          .slice(0, -1)
          .filter((part) => !/^\(.*\)$/.test(part))
          .join("/")}`,
    );
}

/** `/tasks/[taskId]` as the address of one task. */
const address = (route: string) => route.replace(/\[(\w+)\]/g, "$1-1");

describe("every page on a phone", () => {
  it("lists every page of the app", () => {
    expect([...Object.keys(PAGES), ...REDIRECTS].toSorted()).toEqual(
      [...new Set(pageRoutes())].toSorted(),
    );
  });

  it.each(Object.entries(PAGES))("%s: %j", (route, [bar, tab, back]) => {
    const pathname = address(route);
    expect(shouldShowMobileBottomNav(pathname)).toBe(bar === "bar");
    expect(mobileTabPath(pathname)).toBe(tab);
    expect(resolveMobileAppBackTarget(pathname)?.href ?? null).toBe(
      back && address(back),
    );
  });

  // "/" sends a signed-in reader on to /chat, with no page folder here.
  it("treats / as Home", () => {
    expect(shouldShowMobileBottomNav("/")).toBe(true);
    expect(mobileTabPath("/")).toBe(HOME);
    expect(resolveMobileAppBackTarget("/")).toBeNull();
  });

  it("goes back only to pages that exist and are not redirects", () => {
    const targets = Object.values(PAGES).flatMap(([, , back]) => back ?? []);
    expect(targets.filter((back) => !(back in PAGES))).toEqual([]);
  });

  it.each(
    NAV_DESTINATIONS.map(({ href }) => href).filter((href) => href !== TASKS),
  )("treats the nav destination %s as a Menu page", (href) => {
    const list = isPathActive(href, "/company") ? "/you/company" : "/you";
    expect(PAGES[href]).toEqual(["bar", MENU, list]);
  });
});

describe("resolveMobileAppBackTarget", () => {
  it.each([
    ["/contacts", "backToYou"],
    ["/chat/rooms/r1", "backToChats"],
    ["/notifications", "goHome"],
    ["/tasks/t1", "back"],
  ])("names where Back from %s leads: %s", (pathname, labelKey) => {
    expect(resolveMobileAppBackTarget(pathname)?.labelKey).toBe(labelKey);
  });

  it("goes back to Menu whatever the page was opened with", () => {
    for (const search of ["from=home", "projectId=p1&tab=accounts"]) {
      expect(
        resolveMobileAppBackTarget("/social", new URLSearchParams(search)),
      ).toEqual({ href: "/you", labelKey: "backToYou" });
    }
  });

  it.each([
    [
      "/newsletter/issues/i1",
      "projectId=project%2Fone&cursor=old",
      "/newsletter/issues?projectId=project%2Fone",
    ],
    [
      "/ads/campaigns/c1",
      "projectId=p1&accountId=a1&range=7d",
      "/ads?projectId=p1&tab=campaigns&account=a1&range=7d",
    ],
    // An unknown range is dropped.
    [
      "/ads/campaigns/c1",
      "projectId=p1&accountId=a1&range=1y",
      "/ads?projectId=p1&tab=campaigns&account=a1",
    ],
    [
      "/ads/campaigns/c%2F1/edit",
      "projectId=p1&accountId=a1&range=7d",
      "/ads/campaigns/c%2F1?projectId=p1&accountId=a1&range=7d",
    ],
  ])("keeps the project on Back from %s?%s", (pathname, search, href) => {
    expect(
      resolveMobileAppBackTarget(pathname, new URLSearchParams(search))?.href,
    ).toBe(href);
  });

  it("has no Back without an address", () => {
    expect(resolveMobileAppBackTarget(null)).toBeNull();
    expect(shouldShowMobileBottomNav(null)).toBe(false);
  });
});
