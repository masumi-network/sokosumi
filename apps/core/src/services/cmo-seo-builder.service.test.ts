import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
    CMO_APP_BASE_URL: "https://app.cmo.xyz",
    WEB_APP_BASE_URL: "https://app.sokosumi.com",
  }),
}));

const project = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
}));
const suggestion = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn() }));
const sendEmail = vi.hoisted(() => vi.fn());
const findMember = vi.hoisted(() =>
  vi.fn(async (_where: unknown): Promise<unknown> => ({ projectId: "p" })),
);
vi.mock("@/lib/db/prisma", () => ({
  default: {
    project,
    projectSeoSuggestion: suggestion,
    user: {
      findUnique: async () => ({
        email: "owner@example.com",
        name: "Owner",
        emailVerified: true,
      }),
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", async (original) => ({
  ...(await original<typeof import("@/services/cmo-cuso.service")>()),
  findCusoForProject: (where: unknown) => findMember(where),
  requireCuso: async () => ({
    projectId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    workspaceId: "workspace",
    businessName: "Oak",
  }),
  cmoPayer: async () => ({ organizationId: "organization" }),
}));
vi.mock("@/services/marketing-strategy.service", () => ({
  mayApproveMarketingStrategy: async () => true,
}));
vi.mock("@/services/project-test-copy", () => ({
  isTestCopyProject: async () => false,
  TEST_COPY_NOTHING_AT_ONCE: "",
}));
vi.mock("@/lib/redis-rate-limit", () => ({
  incrementRedisRateLimit: async () => 1,
}));
vi.mock("@/lib/cuso-email/config", () => ({ cmoEmailFrom: () => "from" }));
vi.mock("@/clients/email.client", () => ({ sendEmail }));
vi.mock("@sokosumi/email", () => ({
  renderCmoSiteBuilderEmail: async () => ({ subject: "s", html: "h" }),
  renderCmoChangesLiveEmail: async () => ({ subject: "live", html: "h" }),
}));

import { notFound } from "@/helpers/error";
import { signCmoShareToken } from "@/lib/cmo-share-token";
import { signCmoStrategyShareToken } from "@/lib/cmo-strategy-share";
import {
  nextSiteBuilder,
  readCmoSiteBuilder,
  readSharedCmoSeoChanges,
  sendCmoSeoChangesToBuilder,
  tellSenderChangesLive,
} from "./cmo-seo-builder.service";

const PROJECT = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const PURPOSE = "cmo-seo-changes-share:v1";
const stored = {
  name: "Ana",
  email: "ana@example.com",
  linkVersion: 2,
  sentAt: "2026-12-19T10:00:00.000Z",
  sentBy: "user",
};

describe("nextSiteBuilder", () => {
  it("keeps the link and the send time when only the name changes", () => {
    expect(
      nextSiteBuilder(stored, { name: "Ana B", email: "ana@example.com" }),
    ).toEqual({ ...stored, name: "Ana B" });
  });

  it("replaces the link when the email changes or goes away", () => {
    expect(
      nextSiteBuilder(stored, { name: "Ben", email: "ben@example.com" }),
    ).toEqual({
      name: "Ben",
      email: "ben@example.com",
      linkVersion: 3,
      sentAt: null,
      sentBy: null,
    });
    expect(nextSiteBuilder(stored, { name: null, email: null })).toMatchObject({
      email: null,
      linkVersion: 3,
    });
  });

  it("replaces the link for the same builder when the owner asks for a new one", () => {
    expect(
      nextSiteBuilder(stored, {
        name: "Ana",
        email: "ana@example.com",
        newLink: true,
      }),
    ).toEqual({ ...stored, linkVersion: 3, sentAt: null, sentBy: null });
  });
});

describe("readSharedCmoSeoChanges", () => {
  const row = {
    id: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
    kind: "page_change",
    source: "cuso",
    title: "Say what you sell in the title",
    keyword: null,
    pageUrl: "https://example.com/",
    why: "Position 8 with 412 impressions and 3 clicks.",
    body: "Private note",
    newText: "Hand-made oak tables",
    currentText: "Home",
    element: "title",
    draft: null,
    evidence: [],
    status: "approved",
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    doneAt: null,
    verifiedAt: null,
  };

  it("shows the text to change and never the owner's reasons", async () => {
    project.findFirst.mockResolvedValue({
      name: "Oak",
      websiteUrl: "https://example.com",
      cmoSiteBuilder: stored,
    });
    suggestion.findMany.mockResolvedValue([row]);
    const shared = await readSharedCmoSeoChanges(
      signCmoShareToken(PURPOSE, { p: PROJECT, v: 2 }),
    );
    expect(shared?.changes).toEqual([
      {
        id: row.id,
        title: row.title,
        pageUrl: row.pageUrl,
        element: "title",
        currentText: "Home",
        newText: "Hand-made oak tables",
        note: null,
      },
    ]);
    expect(JSON.stringify(shared)).not.toContain("412");
    expect(suggestion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: PROJECT, kind: "page_change", status: "approved" },
      }),
    );
  });

  it("hands over a technical fix with the audit's instruction and counts all approved", async () => {
    project.findFirst.mockResolvedValue({
      name: "Oak",
      websiteUrl: "https://example.com",
      cmoSiteBuilder: stored,
    });
    suggestion.findMany.mockResolvedValue([
      {
        ...row,
        source: "audit",
        newText: null,
        currentText: null,
        element: null,
        why: "Add a canonical link to the page head.",
      },
    ]);
    suggestion.count.mockResolvedValue(140);
    const shared = await readSharedCmoSeoChanges(
      signCmoShareToken(PURPOSE, { p: PROJECT, v: 2 }),
    );
    expect(shared?.total).toBe(140);
    expect(shared?.changes[0]?.note).toBe(
      "Add a canonical link to the page head.",
    );
  });

  it("refuses a replaced link, a forged one and another kind of link", async () => {
    project.findFirst.mockResolvedValue({
      name: "Oak",
      websiteUrl: "https://example.com",
      cmoSiteBuilder: stored,
    });
    const old = signCmoShareToken(PURPOSE, { p: PROJECT, v: 1 });
    const live = signCmoShareToken(PURPOSE, { p: PROJECT, v: 2 });
    expect(await readSharedCmoSeoChanges(old)).toBeNull();
    expect(await readSharedCmoSeoChanges(`${live}x`)).toBeNull();
    expect(
      await readSharedCmoSeoChanges(
        signCmoStrategyShareToken({ projectId: PROJECT, strategyId: PROJECT }),
      ),
    ).toBeNull();
    expect(
      await readSharedCmoSeoChanges(
        signCmoShareToken("other", { p: PROJECT, v: 2 }),
      ),
    ).toBeNull();
  });
});

describe("the stored builder", () => {
  /** The column, compared the way the claim compares it. */
  const column = (value: unknown) => {
    let held = value;
    project.findUnique.mockImplementation(async () => ({
      cmoSiteBuilder: held,
    }));
    project.updateMany.mockImplementation(
      async ({
        where,
        data,
      }: {
        where: { cmoSiteBuilder: { equals: unknown } };
        data: { cmoSiteBuilder: unknown };
      }) => {
        if (
          JSON.stringify(where.cmoSiteBuilder.equals) !== JSON.stringify(held)
        )
          return { count: 0 };
        held = data.cmoSiteBuilder;
        return { count: 1 };
      },
    );
    return {
      read: () => held,
      write: (next: unknown) => {
        held = next;
      },
    };
  };

  it("reads a send time nobody can parse as never sent and keeps the rest", async () => {
    column({ ...stored, sentAt: "yesterday" });
    expect(await readCmoSiteBuilder(PROJECT)).toMatchObject({
      name: "Ana",
      email: "ana@example.com",
      sentAt: null,
    });
  });

  it("takes back a failed send without losing a name saved meanwhile", async () => {
    const before = "2026-12-01T10:00:00.000Z";
    const held = column({ ...stored, sentAt: before });
    suggestion.count.mockResolvedValue(1);
    sendEmail.mockImplementation(async () => {
      held.write({ ...(held.read() as typeof stored), name: "Ana B" });
      throw new Error("mail is down");
    });
    await expect(
      sendCmoSeoChangesToBuilder(
        { userId: "user", projectId: PROJECT },
        new Date("2026-12-19T12:00:00.000Z"),
      ),
    ).rejects.toThrow("mail is down");
    expect(held.read()).toEqual({ ...stored, name: "Ana B", sentAt: before });
  });

  it("tells only the member who sent the link that changes are live, once per audit", async () => {
    sendEmail.mockReset();
    column({ ...stored, sentBy: null });
    await tellSenderChangesLive(
      { projectId: PROJECT, businessName: "Oak" },
      2,
      "audit-1",
    );
    expect(sendEmail).not.toHaveBeenCalled();
    column(stored);
    // The sender left the workspace: the lookup throws, nothing is sent
    // and nothing fails.
    findMember.mockRejectedValueOnce(notFound("Project not found"));
    await tellSenderChangesLive(
      { projectId: PROJECT, businessName: "Oak" },
      2,
      "audit-1",
    );
    expect(sendEmail).not.toHaveBeenCalled();
    await tellSenderChangesLive(
      { projectId: PROJECT, businessName: "Oak" },
      2,
      "audit-1",
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@example.com",
        idempotencyKey: `cmo-changes-live:${PROJECT}:audit-1`,
      }),
    );
  });
});
