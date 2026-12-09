import { MemberRole } from "@sokosumi/core-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getOrganizationBySlugMock = vi.fn();
const getMyMemberInOrganizationMock = vi.fn();
const getActiveOrganizationIdMock = vi.fn();
const fetchDesignMdMarkdownMock = vi.fn();

vi.mock("next-intl/server", () => ({
  getTranslations:
    async () => (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
}));

vi.mock("@/lib/clients/core.client", () => ({
  CoreApiRequestError: class extends Error {
    status?: number;
    constructor(message: string, options?: { status?: number }) {
      super(message);
      this.status = options?.status;
    }
  },
  coreClient: {
    getOrganizationBySlug: (...args: unknown[]) =>
      getOrganizationBySlugMock(...args),
  },
}));

vi.mock("@/lib/services/user.service", () => ({
  userService: {
    getMyMemberInOrganization: (...args: unknown[]) =>
      getMyMemberInOrganizationMock(...args),
    getActiveOrganizationId: (...args: unknown[]) =>
      getActiveOrganizationIdMock(...args),
  },
}));

vi.mock("@/components/design-md/design-md-edit-page-shared", () => ({
  DesignMdLoadError: (props: Record<string, string>) => props,
  fetchDesignMdMarkdown: (...args: unknown[]) =>
    fetchDesignMdMarkdownMock(...args),
}));

vi.mock("@/components/design-md-editor/design-md-editor", () => ({
  DesignMdEditor: (props: { initialMarkdown: string }) => props,
}));

import { CoreApiRequestError } from "@/lib/clients/core.client";
import OrganizationDesignMdEditPage from "./page";

const DESIGN_MD_URL =
  "https://example.public.blob.vercel-storage.com/design-md/organizations/o/a.md";

function organizationWith(metadata: Record<string, string>) {
  return {
    data: {
      id: "org-1",
      name: "Acme",
      slug: "acme",
      metadata: JSON.stringify(metadata),
    },
  };
}

async function renderPage() {
  const page = await OrganizationDesignMdEditPage({
    params: Promise.resolve({ organizationSlug: "acme" }),
  });
  return page.props;
}

describe("OrganizationDesignMdEditPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getOrganizationBySlugMock.mockResolvedValue(
      organizationWith({ designMdUrl: DESIGN_MD_URL }),
    );
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.OWNER,
    });
    getActiveOrganizationIdMock.mockResolvedValue("org-1");
    fetchDesignMdMarkdownMock.mockResolvedValue({ markdown: "# Brand" });
  });

  it("says there is no DESIGN.md yet, not that a fetch failed, and points to Profile", async () => {
    getOrganizationBySlugMock.mockResolvedValue(organizationWith({}));

    expect(await renderPage()).toMatchObject({
      title: "editNoFileTitle",
      description: "editNoFileDescription",
      backHref: "/company/profile",
      backLabel: "editBackToProfile",
    });
  });

  it("asks to switch first when Profile would show another workspace", async () => {
    getOrganizationBySlugMock.mockResolvedValue(organizationWith({}));
    getActiveOrganizationIdMock.mockResolvedValue("org-2");

    expect(await renderPage()).toMatchObject({
      title: "editNoFileTitle",
      description: 'editNoFileOtherWorkspaceDescription:{"name":"Acme"}',
      backHref: "/",
      backLabel: "editBackToHome",
    });
  });

  it("tells a member who is not an owner or admin that they can't edit it", async () => {
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.MEMBER,
    });

    expect(await renderPage()).toMatchObject({
      title: "editUnavailableTitle",
      description: "editNoAccessDescription",
      backHref: "/",
      backLabel: "editBackToHome",
    });
  });

  it("sends someone outside the organization Home, with a button that says so", async () => {
    getOrganizationBySlugMock.mockResolvedValue(null);

    expect(await renderPage()).toMatchObject({
      title: "editUnavailableTitle",
      description: "editNoAccessDescription",
      backHref: "/",
      backLabel: "editBackToHome",
    });
  });

  it("treats an organization Core denies (403) like one outside it, and reads no file", async () => {
    getOrganizationBySlugMock.mockRejectedValue(
      new CoreApiRequestError("Forbidden", { status: 403 }),
    );

    expect(await renderPage()).toMatchObject({
      description: "editNoAccessDescription",
      backHref: "/",
    });
    expect(getMyMemberInOrganizationMock).not.toHaveBeenCalled();
    expect(fetchDesignMdMarkdownMock).not.toHaveBeenCalled();
  });

  it("reads no file for a member who can't edit it", async () => {
    getMyMemberInOrganizationMock.mockResolvedValue({
      role: MemberRole.MEMBER,
    });

    await renderPage();
    expect(fetchDesignMdMarkdownMock).not.toHaveBeenCalled();
  });

  it("keeps the fetch error for a file that exists but could not be loaded", async () => {
    fetchDesignMdMarkdownMock.mockResolvedValue({ error: true });

    expect(await renderPage()).toMatchObject({
      title: "editLoadErrorTitle",
      description: "editLoadErrorDescription",
      backHref: "/company/profile",
    });
  });

  it("opens the editor on the saved file", async () => {
    expect(await renderPage()).toMatchObject({ initialMarkdown: "# Brand" });
  });
});
