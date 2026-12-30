import type { ComponentType } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEVELOPER_DEFAULT_HREF } from "@/app/components/sidebar/components/developer-menu-config";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: async () => undefined,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (href: string) => {
    throw new Error(`REDIRECT:${href}`);
  },
}));
vi.mock("../you/components/you-page-content", () => ({
  YouPageContent: () => {
    throw new Promise(() => {});
  },
}));

type Route = { default: ComponentType };

const loadings: [string, string, () => Promise<Route>][] = [
  ["chat", "home-loading", () => import("../chat/loading")],
  ["chat/rooms", "chat-chats-loading", () => import("../chat/rooms/loading")],
  ["you", "you-loading-identity", () => import("../you/loading")],
  [
    "you/company",
    "mobile-stacked-menu-loading",
    () => import("../you/company/loading"),
  ],
  [
    "you/developer",
    "mobile-stacked-menu-loading",
    () => import("../you/developer/loading"),
  ],
  [
    "you/help",
    "mobile-stacked-menu-loading",
    () => import("../you/help/loading"),
  ],
  [
    "you/legal",
    "mobile-stacked-menu-loading",
    () => import("../you/legal/loading"),
  ],
  [
    "notifications",
    "notifications-loading",
    () => import("../notifications/loading"),
  ],
  [
    "connections",
    "connections-loading",
    () => import("../connections/loading"),
  ],
  ["projects", "projects-loading", () => import("../projects/(root)/loading")],
  ["drive", "files-layout-skeleton-list", () => import("../drive/loading")],
  ["agents/[agentId]", "skeleton", () => import("../agents/[agentId]/loading")],
  [
    "developer/api-keys",
    "developer-section-loading",
    () => import("../developer/api-keys/loading"),
  ],
  [
    "developer/oauth-clients",
    "developer-section-loading",
    () => import("../developer/oauth-clients/loading"),
  ],
  [
    "developer/docs",
    "developer-section-loading",
    () => import("../developer/docs/loading"),
  ],
  [
    "developer/coworkers",
    "developer-list-loading",
    () => import("../developer/coworkers/loading"),
  ],
  [
    "developer/tasks",
    "developer-list-loading",
    () => import("../developer/tasks/loading"),
  ],
  [
    "developer/vendors",
    "developer-list-loading",
    () => import("../developer/vendors/loading"),
  ],
  [
    "developer/coworkers/[id]",
    "developer-detail-loading",
    () => import("../developer/coworkers/[id]/loading"),
  ],
  [
    "developer/vendors/[id]",
    "developer-detail-loading",
    () => import("../developer/vendors/[id]/loading"),
  ],
  [
    "developer/tasks/[taskId]",
    "developer-task-detail-loading",
    () => import("../developer/tasks/[taskId]/loading"),
  ],
];

describe("route loading shells", () => {
  // No request, no session and no translations here: a shell that needs one
  // throws or suspends, and could not paint the moment a link is tapped.
  it.each(loadings)("%s paints its bones at once", async (_, testId, load) => {
    const { default: Loading } = await load();
    const html = renderToString(<Loading />);
    expect(html).toContain('data-slot="skeleton"');
    expect(html).toContain(testId);
  });

  it("keeps the You bones up while its reads run", async () => {
    const { default: YouPage } = await import("../you/page");
    expect(renderToString(await YouPage())).toContain("you-loading-identity");
  });

  it("sends the bare Developer route on without a shell of its own", async () => {
    const { default: DeveloperRoute } = await import("../developer/page");
    await expect(
      DeveloperRoute({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow(`REDIRECT:${DEVELOPER_DEFAULT_HREF}`);
  });
});

const pages = import.meta.glob<{ instant?: unknown }>([
  "../\\(welcome\\)/home-page.tsx",
  "../agents/\\[agentId\\]/page.tsx",
  "../chat/{page,rooms/page}.tsx",
  "../connections/page.tsx",
  "../developer/{docs,api-keys,oauth-clients}/page.tsx",
  "../developer/{coworkers,tasks,vendors}/**/page.tsx",
  "../drive/page.tsx",
  "../notifications/page.tsx",
  "../projects/\\(root\\)/page.tsx",
  "../you/**/page.tsx",
]);

describe("routes with a loading shell", () => {
  it("covers every one of them", () => {
    expect(Object.keys(pages)).toHaveLength(loadings.length + 1);
  });

  // `instant = false` would drop the prefetched shell and leave a tap waiting.
  it.each(Object.keys(pages))("%s keeps Instant navigation", async (path) => {
    expect((await pages[path]?.())?.instant).not.toBe(false);
  });
});
