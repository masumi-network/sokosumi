import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NEWSLETTER,
  NEWSLETTER_ISSUE,
  NEWSLETTER_ISSUE_ID,
  NEWSLETTER_NOW,
  NEWSLETTER_PROJECT_ID,
  NEWSLETTER_SUBSCRIBER,
  NEWSLETTER_WORKSPACE_ID,
} from "@/test/newsletter";

const m = vi.hoisted(() => ({
  requireCuso: vi.fn(),
  cmoPayer: vi.fn(),
  mayApprove: vi.fn(),
  isTestCopy: vi.fn(),
  approvedStrategy: vi.fn(),
  listStrategyFiles: vi.fn(),
  readPieceText: vi.fn(),
  newsletterFindUnique: vi.fn(),
  sendingDomainFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  botFindUnique: vi.fn(),
  subscriberFindMany: vi.fn(),
  subscriberCount: vi.fn(),
  countSubscribers: vi.fn(),
  getNewsletter: vi.fn(),
  putNewsletter: vi.fn(),
  addSubscriber: vi.fn(),
  importSubscribers: vi.fn(),
  listIssues: vi.fn(),
  getIssue: vi.fn(),
  createIssue: vi.fn(),
  patchIssue: vi.fn(),
  submitIssue: vi.fn(),
  approveIssue: vi.fn(),
  scheduleIssue: vi.fn(),
  cancelIssue: vi.fn(),
  sendIssue: vi.fn(),
  getAnalytics: vi.fn(),
  getSendingDomain: vi.fn(),
  putSendingDomain: vi.fn(),
  checkSendingDomain: vi.fn(),
  resolveSendingContext: vi.fn(),
  renderNewsletterEmail: vi.fn(),
  sendEmails: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("@sentry/node", () => ({ captureException: m.captureException }));
vi.mock("@sokosumi/email", () => ({
  renderNewsletterEmail: m.renderNewsletterEmail,
}));
vi.mock("@/clients/email.client", () => ({
  sendEmails: m.sendEmails,
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({ NEWSLETTER_FROM_DOMAIN: "mail.sokosumi.com" }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    newsletter: { findUnique: m.newsletterFindUnique },
    newsletterSendingDomain: { findUnique: m.sendingDomainFindUnique },
    user: { findUnique: m.userFindUnique },
    sokoBot: { findUnique: m.botFindUnique },
    newsletterSubscriber: {
      findMany: m.subscriberFindMany,
      count: m.subscriberCount,
    },
  },
}));
vi.mock("@/services/cmo-cuso.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-cuso.service")>();
  return {
    ...actual,
    requireCuso: m.requireCuso,
    cmoPayer: m.cmoPayer,
  };
});
vi.mock("@/services/cmo-strategy.service", () => ({
  readCmoPieceText: m.readPieceText,
}));
vi.mock("@/services/marketing-strategy.service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/services/marketing-strategy.service")
    >();
  return {
    ...actual,
    approvedMarketingStrategy: m.approvedStrategy,
    listMarketingStrategyFiles: m.listStrategyFiles,
    mayApproveMarketingStrategy: m.mayApprove,
  };
});
vi.mock("@/services/project-test-copy", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/project-test-copy")>();
  return {
    ...actual,
    isTestCopyProject: m.isTestCopy,
  };
});
vi.mock("@/services/newsletter.service", () => ({
  getNewsletter: m.getNewsletter,
  putNewsletter: m.putNewsletter,
  addNewsletterSubscriber: m.addSubscriber,
  importNewsletterSubscribers: m.importSubscribers,
  countNewsletterSubscribers: m.countSubscribers,
}));
vi.mock("@/services/newsletter-issues.service", () => ({
  listNewsletterIssues: m.listIssues,
  getNewsletterIssue: m.getIssue,
  createNewsletterIssue: m.createIssue,
  patchNewsletterIssue: m.patchIssue,
  submitNewsletterIssue: m.submitIssue,
  approveNewsletterIssue: m.approveIssue,
  scheduleNewsletterIssue: m.scheduleIssue,
  cancelNewsletterIssue: m.cancelIssue,
}));
vi.mock("@/services/newsletter-send.service", () => ({
  sendNewsletterIssue: m.sendIssue,
}));
vi.mock("@/services/newsletter-analytics.service", () => ({
  getNewsletterAnalytics: m.getAnalytics,
}));
vi.mock("@/services/newsletter-sending-domain.service", () => ({
  getNewsletterSendingDomain: m.getSendingDomain,
  putNewsletterSendingDomain: m.putSendingDomain,
  checkNewsletterSendingDomain: m.checkSendingDomain,
  resolveNewsletterSendingContext: m.resolveSendingContext,
}));

import {
  CmoConflictError,
  CmoForbiddenError,
} from "@/services/cmo-cuso.service";
import {
  createCmoNewsletterIssue,
  getCmoNewsletter,
  importCmoNewsletterSubscribers,
  markdownToNewsletterBlocks,
  sendCmoNewsletterIssue,
  sendCmoNewsletterTestEmail,
} from "./cmo-newsletter.service";

const TARGET = { userId: "user_1", projectId: NEWSLETTER_PROJECT_ID };
const CUSO = {
  sokoBotId: "bot_1",
  projectId: NEWSLETTER_PROJECT_ID,
  workspaceId: NEWSLETTER_WORKSPACE_ID,
  businessName: "Acme",
  websiteUrl: "https://acme.example",
  createdAt: NEWSLETTER_NOW,
  brandBrain: null,
  brandBrainUpdatedAt: null,
  brandBrainConfirmedAt: null,
};

beforeEach(() => {
  vi.resetAllMocks();
  m.requireCuso.mockResolvedValue(CUSO);
  m.cmoPayer.mockResolvedValue({ organizationId: "org_1" });
  m.mayApprove.mockResolvedValue(true);
  m.isTestCopy.mockResolvedValue(false);
  m.approvedStrategy.mockResolvedValue(null);
  m.listStrategyFiles.mockResolvedValue(new Map());
  m.newsletterFindUnique.mockResolvedValue(NEWSLETTER);
  m.sendingDomainFindUnique.mockResolvedValue({
    status: "VERIFIED",
    fromAddress: "news@acme.example",
  });
  m.subscriberCount.mockResolvedValue(42);
  m.userFindUnique.mockResolvedValue({
    email: "founder@acme.example",
    emailVerified: true,
    name: "Ada",
  });
  m.botFindUnique.mockResolvedValue({ ingestTimezone: "Europe/Berlin" });
  m.getSendingDomain.mockResolvedValue(null);
  m.getNewsletter.mockResolvedValue(NEWSLETTER);
  m.resolveSendingContext.mockResolvedValue({
    sender: {
      from: "Acme <news@acme.example>",
      replyTo: "founder@acme.example",
    },
    domain: { id: "dom_1" },
  });
  m.renderNewsletterEmail.mockResolvedValue({
    subject: "[Test] Spring update",
    html: "<p>Preview</p>",
    text: "Preview",
  });
  m.sendEmails.mockResolvedValue([{ id: "msg_test_1" }]);
  m.countSubscribers.mockResolvedValue({
    PENDING: 1,
    ACTIVE: 42,
    UNSUBSCRIBED: 2,
    BOUNCED: 0,
  });
  m.subscriberFindMany.mockResolvedValue([NEWSLETTER_SUBSCRIBER]);
  m.listIssues.mockResolvedValue({ issues: [NEWSLETTER_ISSUE] });
  m.getAnalytics.mockResolvedValue({
    totals: {
      sent: 40,
      delivered: 39,
      uniqueOpens: 18,
      uniqueClicks: 6,
      openRate: 18 / 39,
      clickRate: 6 / 39,
      unsubscribes: 1,
      bounces: 0,
    },
  });
});

describe("markdownToNewsletterBlocks", () => {
  it("converts headings, dividers, and paragraphs into safe blocks", () => {
    expect(
      markdownToNewsletterBlocks(
        "# Launch week\n\nWe shipped the new release.\n\n---\n\n## What changed\n\nFaster setup and [docs](https://acme.example).",
      ),
    ).toEqual([
      { type: "heading", level: 1, text: "Launch week" },
      { type: "text", text: "We shipped the new release." },
      { type: "divider" },
      { type: "heading", level: 2, text: "What changed" },
      { type: "text", text: "Faster setup and [docs](https://acme.example)." },
    ]);
  });
});

describe("cmo-newsletter.service", () => {
  it("returns defaults and calendar newsletter drafts before a newsletter is configured", async () => {
    m.newsletterFindUnique.mockResolvedValue(null);
    const state = await getCmoNewsletter(TARGET);
    expect(state.newsletter).toBeNull();
    expect(state.defaultName).toBe("Acme Newsletter");
    expect(state.defaultReplyTo).toBe("founder@acme.example");
    expect(state.sendingDomain.fallbackAvailable).toBe(false);
    expect(state.analytics).toBeNull();
  });

  it("refuses sending without mutating status when sending domain is not verified", async () => {
    m.sendingDomainFindUnique.mockResolvedValue(null);
    m.getIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      status: "DRAFT",
      revision: 2,
    });
    await expect(
      sendCmoNewsletterIssue(TARGET, NEWSLETTER_ISSUE_ID, { revision: 2 }),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.submitIssue).not.toHaveBeenCalled();
    expect(m.approveIssue).not.toHaveBeenCalled();
    expect(m.sendIssue).not.toHaveBeenCalled();
  });

  it("hides subscriber PII from non-owner members", async () => {
    m.mayApprove.mockResolvedValue(false);
    const state = await getCmoNewsletter(TARGET);
    expect(state.subscribers).toEqual([]);
    expect(state.subscriberCounts.ACTIVE).toBe(42);
  });

  it("refuses mutations on test copies (ADR 0073)", async () => {
    m.isTestCopy.mockResolvedValue(true);
    await expect(
      sendCmoNewsletterIssue(TARGET, NEWSLETTER_ISSUE_ID, { revision: 0 }),
    ).rejects.toBeInstanceOf(CmoConflictError);
    expect(m.submitIssue).not.toHaveBeenCalled();
    expect(m.sendIssue).not.toHaveBeenCalled();
  });

  it("refuses mutations from non-owner/non-admin members", async () => {
    m.mayApprove.mockResolvedValue(false);
    await expect(
      importCmoNewsletterSubscribers(
        TARGET,
        { csv: "email\na@b.com", consent: "ASK" },
        new Request("https://cmo.xyz"),
      ),
    ).rejects.toBeInstanceOf(CmoForbiddenError);
    expect(m.importSubscribers).not.toHaveBeenCalled();
  });

  it("approves and sends a draft directly without creating a Sokosumi Task (ADR 0077)", async () => {
    m.getIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      status: "DRAFT",
      revision: 2,
    });
    m.submitIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      status: "NEEDS_APPROVAL",
      revision: 3,
    });
    m.approveIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      status: "NEEDS_APPROVAL",
      approvedAt: NEWSLETTER_NOW,
      approvedByUserId: "user_1",
      revision: 4,
    });
    m.scheduleIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      status: "SCHEDULED",
      revision: 5,
    });
    m.sendIssue.mockResolvedValue(undefined);

    await sendCmoNewsletterIssue(TARGET, NEWSLETTER_ISSUE_ID, { revision: 2 });

    expect(m.submitIssue).toHaveBeenCalledWith(
      {
        projectId: NEWSLETTER_PROJECT_ID,
        workspaceId: NEWSLETTER_WORKSPACE_ID,
      },
      NEWSLETTER_ISSUE_ID,
      2,
      null,
    );
    expect(m.approveIssue).toHaveBeenCalledWith(
      {
        projectId: NEWSLETTER_PROJECT_ID,
        workspaceId: NEWSLETTER_WORKSPACE_ID,
      },
      NEWSLETTER_ISSUE_ID,
      3,
      "user_1",
    );
    expect(m.scheduleIssue).toHaveBeenCalledWith(
      {
        projectId: NEWSLETTER_PROJECT_ID,
        workspaceId: NEWSLETTER_WORKSPACE_ID,
      },
      NEWSLETTER_ISSUE_ID,
      4,
      expect.any(Date),
      "Europe/Berlin",
      true,
    );
    expect(m.sendIssue).toHaveBeenCalledWith(NEWSLETTER_ISSUE_ID);
  });

  it("loads a calendar newsletter piece via readCmoPieceText when entryId is given", async () => {
    m.readPieceText.mockResolvedValue("# May issue\n\nHello subscribers.");
    m.createIssue.mockResolvedValue(NEWSLETTER_ISSUE);

    await createCmoNewsletterIssue(TARGET, {
      subject: "May issue",
      entryId: "entry-1",
    });

    expect(m.readPieceText).toHaveBeenCalledWith({
      ...TARGET,
      entryId: "entry-1",
    });
    expect(m.createIssue).toHaveBeenCalledWith(
      {
        projectId: NEWSLETTER_PROJECT_ID,
        workspaceId: NEWSLETTER_WORKSPACE_ID,
      },
      expect.objectContaining({
        subject: "May issue",
        template: "TEXT",
        content: [{ type: "text", text: "Hello subscribers." }],
      }),
    );
  });

  it("sends a test preview email strictly to the owner's email without mutating issue status", async () => {
    m.getIssue.mockResolvedValue({
      ...NEWSLETTER_ISSUE,
      subject: "Spring update",
      status: "DRAFT",
      revision: 2,
    });

    const result = await sendCmoNewsletterTestEmail(
      TARGET,
      NEWSLETTER_ISSUE_ID,
    );

    expect(result).toEqual({ sentTo: "founder@acme.example" });
    expect(m.renderNewsletterEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        issue: expect.objectContaining({ subject: "[Test] Spring update" }),
        unsubscribeUrl: "#",
      }),
    );
    expect(m.sendEmails).toHaveBeenCalledWith([
      expect.objectContaining({
        to: "founder@acme.example",
        from: "Acme <news@acme.example>",
        tag: "newsletter-test",
      }),
    ]);
    expect(m.submitIssue).not.toHaveBeenCalled();
    expect(m.approveIssue).not.toHaveBeenCalled();
    expect(m.scheduleIssue).not.toHaveBeenCalled();
    expect(m.sendIssue).not.toHaveBeenCalled();
  });

  it("refuses test email when sending domain is unverified or on test copies", async () => {
    m.sendingDomainFindUnique.mockResolvedValue(null);
    await expect(
      sendCmoNewsletterTestEmail(TARGET, NEWSLETTER_ISSUE_ID),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.sendEmails).not.toHaveBeenCalled();

    m.sendingDomainFindUnique.mockResolvedValue({
      status: "VERIFIED",
      fromAddress: "news@acme.example",
    });
    m.isTestCopy.mockResolvedValue(true);
    await expect(
      sendCmoNewsletterTestEmail(TARGET, NEWSLETTER_ISSUE_ID),
    ).rejects.toBeInstanceOf(CmoConflictError);
    expect(m.sendEmails).not.toHaveBeenCalled();

    m.isTestCopy.mockResolvedValue(false);
    m.userFindUnique.mockResolvedValue({
      email: "founder@acme.example",
      emailVerified: false,
      name: "Ada",
    });
    await expect(
      sendCmoNewsletterTestEmail(TARGET, NEWSLETTER_ISSUE_ID),
    ).rejects.toMatchObject({ status: 409 });
    expect(m.sendEmails).not.toHaveBeenCalled();
  });
});
