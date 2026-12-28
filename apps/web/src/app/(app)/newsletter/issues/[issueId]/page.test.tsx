import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreApiRequestError } from "@/lib/clients/core.request";
import messages from "@/messages/en.json";
import {
  NEWSLETTER_ANALYTICS,
  NEWSLETTER_ISSUE,
  NEWSLETTER_PROJECT_ID,
  NEWSLETTER_SENDING_DOMAIN_STATE,
  PUBLIC_NEWSLETTER_SLUG,
} from "@/test/newsletter";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  get: vi.fn(),
  settings: vi.fn(),
  project: vi.fn(),
  listProjects: vi.fn(),
  editor: vi.fn(),
  marker: vi.fn(),
  subscribers: vi.fn(),
  analytics: vi.fn(),
  sendingDomain: vi.fn(),
  openProjectScope: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  usePathname: () => `/newsletter/issues/${NEWSLETTER_ISSUE.id}`,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/services/newsletter.service", () => ({
  newsletterService: {
    isEnabled: mocks.enabled,
    getIssue: mocks.get,
    getSettings: mocks.settings,
    listSubscribers: mocks.subscribers,
    getIssueAnalytics: mocks.analytics,
    getSendingDomain: mocks.sendingDomain,
  },
}));
vi.mock("@/lib/services/project.service", () => ({
  projectService: {
    getProjectById: mocks.project,
    listProjects: mocks.listProjects,
  },
}));
vi.mock("@/app/components/project-scope/project-scope-marker", () => ({
  ProjectScopeMarker: (props: object) => {
    mocks.marker(props);
    return null;
  },
}));
vi.mock("../issue-editor", () => ({
  NewsletterIssueEditor: (props: object) => {
    mocks.editor(props);
    return <p>Issue editor</p>;
  },
}));

vi.mock("@/app/components/project-scope/sidebar-project-scope-state", () => ({
  openProjectScope: mocks.openProjectScope,
  openScopeCreate: vi.fn(),
  setScopeCreateOpen: vi.fn(),
}));
vi.mock("@/app/components/project-scope/use-scope-projects", async () => {
  const { scopeProjectsState } = await import(
    "@/app/components/project-scope/project-scope-fixtures"
  );
  return {
    usePrefetchScopeProjects: () => () => undefined,
    useHasAnyScopeProject: () => ({ isPending: false, hasProjects: true }),
    useScopeProjects: () => scopeProjectsState(),
  };
});
vi.mock("@/app/components/project-scope/use-project-scope", () => ({
  useProjectScopeSwitch: () => ({ select: () => undefined }),
}));

import NewsletterIssuePage from "./page";

const PROPS = {
  params: Promise.resolve({ issueId: NEWSLETTER_ISSUE.id }),
  searchParams: Promise.resolve({ projectId: NEWSLETTER_PROJECT_ID }),
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.enabled.mockResolvedValue(true);
  mocks.project.mockResolvedValue({
    id: NEWSLETTER_PROJECT_ID,
    name: "Launch",
  });
  mocks.settings.mockResolvedValue({
    id: "n1",
    publicSlug: PUBLIC_NEWSLETTER_SLUG,
    senderName: "Ada",
  });
  mocks.subscribers.mockResolvedValue({ data: { counts: { ACTIVE: 3 } } });
  mocks.get.mockResolvedValue(NEWSLETTER_ISSUE);
  mocks.sendingDomain.mockResolvedValue(NEWSLETTER_SENDING_DOMAIN_STATE);
  mocks.listProjects.mockResolvedValue({ projects: [], pagination: null });
});
describe("newsletter issue page", () => {
  it("passes the AI review notice from the generated draft URL", async () => {
    render(
      await NewsletterIssuePage({
        ...PROPS,
        searchParams: Promise.resolve({
          projectId: NEWSLETTER_PROJECT_ID,
          draftedBySokoBot: "true",
        }),
      }),
    );
    expect(mocks.editor).toHaveBeenCalledWith(
      expect.objectContaining({ draftedBySokoBot: true }),
    );
  });
  it("loads the issue of the chosen project and reports the project", async () => {
    render(await NewsletterIssuePage(PROPS));
    expect(mocks.get).toHaveBeenCalledWith(
      NEWSLETTER_PROJECT_ID,
      NEWSLETTER_ISSUE.id,
    );
    expect(mocks.sendingDomain).toHaveBeenCalledWith(NEWSLETTER_PROJECT_ID);
    expect(mocks.editor).toHaveBeenCalledWith(
      expect.objectContaining({
        issue: NEWSLETTER_ISSUE,
        projectId: NEWSLETTER_PROJECT_ID,
        newsletter: expect.objectContaining({
          publicSlug: PUBLIC_NEWSLETTER_SLUG,
          senderName: "Ada",
        }),
        sendingDomain: NEWSLETTER_SENDING_DOMAIN_STATE,
      }),
    );
    expect(mocks.marker).toHaveBeenCalledWith({
      projectId: NEWSLETTER_PROJECT_ID,
    });
    expect(screen.getByRole("link", { name: "Issues.title" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  it("hides disabled newsletters and missing issues", async () => {
    mocks.enabled.mockResolvedValue(false);
    await expect(NewsletterIssuePage(PROPS)).rejects.toThrow("NOT_FOUND");
    expect(mocks.get).not.toHaveBeenCalled();
    mocks.enabled.mockResolvedValue(true);
    mocks.get.mockResolvedValue(null);
    await expect(NewsletterIssuePage(PROPS)).rejects.toThrow("NOT_FOUND");
  });
  it("shows not found for a missing project instead of failing on its subscribers", async () => {
    mocks.get.mockResolvedValue(null);
    mocks.subscribers.mockRejectedValue(new Error("Project not found"));
    await expect(NewsletterIssuePage(PROPS)).rejects.toThrow("NOT_FOUND");
    expect(mocks.subscribers).not.toHaveBeenCalled();
  });
  it("returns to settings until a newsletter exists", async () => {
    mocks.settings.mockResolvedValue(null);
    await expect(NewsletterIssuePage(PROPS)).rejects.toThrow(
      `REDIRECT:/newsletter/settings?projectId=${NEWSLETTER_PROJECT_ID}`,
    );
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("shows the unknown-project notice instead of the editor", async () => {
    mocks.project.mockResolvedValue(null);
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {await NewsletterIssuePage(PROPS)}
      </NextIntlClientProvider>,
    );
    expect(screen.getByText("pickUnavailable")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Select a project" }),
    ).toBeInTheDocument();
    expect(mocks.openProjectScope).not.toHaveBeenCalled();
    expect(mocks.get).not.toHaveBeenCalled();
  });
  it("loads lifetime analytics only for sent issues", async () => {
    await NewsletterIssuePage(PROPS);
    expect(mocks.analytics).not.toHaveBeenCalled();
    mocks.get.mockResolvedValue({ ...NEWSLETTER_ISSUE, status: "SENT" });
    const analytics = { totals: NEWSLETTER_ANALYTICS.totals, topLinks: [] };
    mocks.analytics.mockResolvedValue(analytics);
    render(await NewsletterIssuePage(PROPS));
    expect(mocks.analytics).toHaveBeenCalledExactlyOnceWith(
      NEWSLETTER_PROJECT_ID,
      NEWSLETTER_ISSUE.id,
    );
    expect(mocks.editor).toHaveBeenLastCalledWith(
      expect.objectContaining({ analytics }),
    );
  });
  it("hides sent issues when Core rejects analytics beta access and preserves other failures", async () => {
    mocks.get.mockResolvedValue({ ...NEWSLETTER_ISSUE, status: "SENT" });
    mocks.analytics.mockRejectedValue(
      new CoreApiRequestError("Not enabled", { status: 404 }),
    );
    await expect(NewsletterIssuePage(PROPS)).rejects.toThrow("NOT_FOUND");
    const failure = new Error("Unavailable");
    mocks.analytics.mockRejectedValue(failure);
    await expect(NewsletterIssuePage(PROPS)).rejects.toBe(failure);
  });
});
