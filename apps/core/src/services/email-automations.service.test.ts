import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchEmailDelivery,
  getEmailAutomationAnalytics,
  processEmailEnrollment,
  sendDueEmailAutomations,
  transactionalWarmupReserve,
} from "./email-automations-send.service";
import { emitProjectEmailEvent } from "./email-events.service";
import {
  activateEmailSequence,
  createEmailSequence,
  pauseEmailSequence,
} from "./email-sequences.service";
import {
  createEmailTemplate,
  previewEmailTemplate,
  resolveProjectEmailSender,
  testSendEmailTemplate,
  updateEmailTemplate,
} from "./email-templates.service";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const NEWSLETTER_ID = "33333333-3333-4333-8333-333333333333";
const TEMPLATE_ID = "44444444-4444-4444-8444-444444444444";
const SEQUENCE_ID = "55555555-5555-4555-8555-555555555555";
const STEP_ID = "66666666-6666-4666-8666-666666666666";
const SUBSCRIBER_ID = "77777777-7777-4777-8777-777777777777";
const ENROLLMENT_ID = "88888888-8888-4888-8888-888888888888";
const DELIVERY_ID = "99999999-9999-4999-8999-999999999999";
const DOMAIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SCOPE = { projectId: PROJECT_ID, workspaceId: WORKSPACE_ID };
const NOW = new Date("2026-12-04T10:00:00.000Z");

const m = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  pauseIfUnhealthy: vi.fn(),
  requireScopedProject: vi.fn(),
  prisma: {
    project: { findUnique: vi.fn() },
    newsletter: { findUnique: vi.fn(), create: vi.fn() },
    newsletterSendingDomain: { findUnique: vi.fn(), update: vi.fn() },
    newsletterSubscriber: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    newsletterEvent: { count: vi.fn() },
    emailTemplate: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    emailSequence: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      count: vi.fn(),
    },
    emailSequenceStep: {
      findUnique: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(),
    },
    emailEnrollment: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      groupBy: vi.fn(),
      count: vi.fn(),
    },
    emailDelivery: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/db/prisma", () => ({ default: m.prisma }));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async <T>(
    callback: (tx: typeof m.prisma) => Promise<T>,
  ) => callback(m.prisma),
}));
vi.mock("@/clients/email.client", () => ({
  sendEmail: m.sendEmail,
}));
vi.mock("@/services/newsletter-sending-domain-warmup.service", () => ({
  pauseNewsletterSendingDomainIfUnhealthy: m.pauseIfUnhealthy,
}));
vi.mock("@/services/project-social-connections.service", () => ({
  requireScopedProject: m.requireScopedProject,
}));
vi.mock("@/lib/newsletter/email", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/newsletter/email")>();
  return {
    ...actual,
    newsletterUnsubscribeOptions: () => ({
      unsubscribeUrl:
        "https://api.sokosumi.com/v1/public/newsletter/unsubscribe?token=signed",
      headers: {
        "List-Unsubscribe":
          "<https://api.sokosumi.com/v1/public/newsletter/unsubscribe?token=signed>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    }),
  };
});

const NEWSLETTER = {
  id: NEWSLETTER_ID,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  name: "CMO.XYZ",
  senderName: "Cuso at CMO.XYZ",
  replyTo: "hello@cmo.xyz",
  brand: { accentColor: "#111111" },
  publicSlug: "cmo-xyz-1234",
};

const VIP_TEMPLATE = {
  id: TEMPLATE_ID,
  newsletterId: NEWSLETTER_ID,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  key: "cmo_vip_invite",
  name: "VIP Invite",
  category: "TRANSACTIONAL" as const,
  triggerEvent: "cmo.waitlist.vip_invited",
  subjectTemplate: "You're invited, {{firstName}}!",
  previewTextTemplate: "Claim your VIP link from {{inviterName}}",
  template: "BUTTONS",
  content: [
    { type: "heading", level: 1, text: "Welcome {{firstName}}" },
    { type: "button", label: "Claim VIP", url: "{{vipInviteUrl}}" },
  ],
  status: "APPROVED" as const,
  approvedByUserId: null,
  approvedAt: NOW,
  revision: 0,
  creatorUserId: null,
  creatorCoworkerId: null,
  creatorSokoBotId: null,
  createdAt: NOW,
  updatedAt: NOW,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  m.requireScopedProject.mockResolvedValue({ id: PROJECT_ID });
  m.prisma.newsletter.findUnique.mockResolvedValue(NEWSLETTER);
  m.prisma.newsletterSendingDomain.findUnique.mockResolvedValue(null);
  m.prisma.$transaction.mockImplementation(
    async (cb: (tx: typeof m.prisma) => Promise<unknown>) => cb(m.prisma),
  );
  m.sendEmail.mockResolvedValue({ id: "re_msg_1" });
  m.pauseIfUnhealthy.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveProjectEmailSender", () => {
  it("uses the project's verified NewsletterSendingDomain when available", async () => {
    m.prisma.newsletterSendingDomain.findUnique.mockResolvedValue({
      id: DOMAIN_ID,
      projectId: PROJECT_ID,
      domain: "cmo.xyz",
      fromAddress: "cuso@cmo.xyz",
      status: "VERIFIED",
      warmupPausedAt: null,
    });
    const result = await resolveProjectEmailSender(NEWSLETTER);
    expect(result.sender.from).toBe('"Cuso at CMO.XYZ" <cuso@cmo.xyz>');
    expect(result.domain?.id).toBe(DOMAIN_ID);
    expect(result.paused).toBe(false);
  });

  it("falls back to RESEND_FROM_EMAIL when no verified custom domain exists", async () => {
    m.prisma.newsletterSendingDomain.findUnique.mockResolvedValue({
      id: DOMAIN_ID,
      projectId: PROJECT_ID,
      domain: "cmo.xyz",
      fromAddress: "cuso@cmo.xyz",
      status: "PENDING",
      warmupPausedAt: null,
    });
    const result = await resolveProjectEmailSender(NEWSLETTER);
    expect(result.sender.from).toContain("<");
    expect(result.sender.from).not.toContain("cuso@cmo.xyz");
    expect(result.domain).toBeNull();
    expect(result.paused).toBe(false);
  });
});

describe("email templates", () => {
  it("auto-activates templates created or updated by agents without a human click", async () => {
    m.prisma.emailTemplate.create.mockResolvedValue(VIP_TEMPLATE);
    const created = await createEmailTemplate(SCOPE, {
      key: "cmo_vip_invite",
      name: "VIP Invite",
      category: "TRANSACTIONAL",
      triggerEvent: "cmo.waitlist.vip_invited",
      subjectTemplate: "You're invited, {{firstName}}!",
      template: "BUTTONS",
      content: [{ type: "text", text: "Hi {{firstName}}" }],
      status: "APPROVED",
    });
    expect(created.status).toBe("APPROVED");

    m.prisma.emailTemplate.findFirst.mockResolvedValue(VIP_TEMPLATE);
    m.prisma.emailTemplate.update.mockResolvedValue({
      ...VIP_TEMPLATE,
      subjectTemplate: "Updated subject for {{firstName}}",
      revision: 1,
    });
    const updated = await updateEmailTemplate(SCOPE, TEMPLATE_ID, {
      subjectTemplate: "Updated subject for {{firstName}}",
    });
    expect(updated.revision).toBe(1);
    expect(updated.status).toBe("APPROVED");
  });

  it("previews interpolated variables and test-sends with [TEST] subject prefix", async () => {
    m.prisma.emailTemplate.findFirst.mockResolvedValue(VIP_TEMPLATE);
    const preview = await previewEmailTemplate(SCOPE, {
      templateId: TEMPLATE_ID,
      variables: {
        firstName: "Ada",
        inviterName: "Patrick",
        vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_123",
      },
    });
    expect(preview.subject).toBe("You're invited, Ada!");
    expect(preview.html).toContain(
      'href="https://www.cmo.xyz/invite/?token=vip_123"',
    );
    expect(preview.variables).toEqual([
      "firstName",
      "inviterName",
      "vipInviteUrl",
    ]);

    const testSent = await testSendEmailTemplate(SCOPE, TEMPLATE_ID, {
      to: "ada@example.com",
      variables: {
        firstName: "Ada",
        vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_123",
      },
    });
    expect(testSent.sent).toBe(1);
    expect(testSent.subject).toBe("[TEST] You're invited, Ada!");
    expect(m.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "ada@example.com",
        subject: "[TEST] You're invited, Ada!",
        tag: "email-automation-test",
      }),
    );
  });
});

describe("email sequences", () => {
  it("creates, activates, and pauses sequences directly without approval blocks", async () => {
    m.prisma.emailTemplate.findMany.mockResolvedValue([
      { id: TEMPLATE_ID, status: "APPROVED" },
    ]);
    m.prisma.emailSequence.create.mockResolvedValue({ id: SEQUENCE_ID });
    m.prisma.emailSequenceStep.createMany.mockResolvedValue({ count: 1 });
    m.prisma.emailEnrollment.groupBy.mockResolvedValue([]);
    m.prisma.emailSequence.findFirst.mockResolvedValue({
      id: SEQUENCE_ID,
      newsletterId: NEWSLETTER_ID,
      projectId: PROJECT_ID,
      workspaceId: WORKSPACE_ID,
      key: "waitlist_nurture",
      name: "Waitlist Nurture",
      description: null,
      status: "DRAFT",
      triggerType: "EVENT",
      triggerConfig: { event: "cmo.waitlist.joined" },
      stopConditions: [{ event: "cmo.waitlist.vip_invited" }],
      quietHours: null,
      approvedByUserId: null,
      approvedAt: null,
      revision: 0,
      createdAt: NOW,
      updatedAt: NOW,
      steps: [
        {
          id: STEP_ID,
          sequenceId: SEQUENCE_ID,
          position: 0,
          delayMinutes: 0,
          templateId: TEMPLATE_ID,
          condition: null,
          createdAt: NOW,
          updatedAt: NOW,
          template: {
            id: TEMPLATE_ID,
            key: "cmo_vip_invite",
            name: "VIP Invite",
            status: "APPROVED",
          },
        },
      ],
    });

    const seq = await createEmailSequence(SCOPE, {
      key: "waitlist_nurture",
      name: "Waitlist Nurture",
      triggerType: "EVENT",
      triggerConfig: { event: "cmo.waitlist.joined" },
      stopConditions: [{ event: "cmo.waitlist.vip_invited" }],
      status: "DRAFT",
      steps: [{ delayMinutes: 0, templateId: TEMPLATE_ID }],
    });
    expect(seq.steps).toHaveLength(1);

    m.prisma.emailSequence.update.mockResolvedValue({ id: SEQUENCE_ID });
    await activateEmailSequence(SCOPE, SEQUENCE_ID);
    expect(m.prisma.emailSequence.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "ACTIVE" }),
      }),
    );

    await pauseEmailSequence(SCOPE, SEQUENCE_ID);
    expect(m.prisma.emailSequence.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "PAUSED" }),
      }),
    );
  });
});

describe("emitProjectEmailEvent", () => {
  it("exits matching stopConditions, queues transactional email, and enrolls in active sequences", async () => {
    m.prisma.newsletterSubscriber.findUnique.mockResolvedValue(null);
    m.prisma.newsletterSubscriber.create.mockResolvedValue({
      id: SUBSCRIBER_ID,
      newsletterId: NEWSLETTER_ID,
      email: "ada@example.com",
      name: "Ada",
      status: "ACTIVE",
    });
    m.prisma.emailEnrollment.findMany.mockResolvedValue([
      {
        id: ENROLLMENT_ID,
        sequence: {
          stopConditions: [{ event: "cmo.waitlist.vip_invited" }],
        },
      },
    ]);
    m.prisma.emailEnrollment.updateMany.mockResolvedValue({ count: 1 });
    m.prisma.emailTemplate.findMany.mockResolvedValue([VIP_TEMPLATE]);
    m.prisma.emailDelivery.createMany.mockResolvedValue({ count: 1 });
    m.prisma.emailDelivery.findUnique.mockResolvedValue({
      id: DELIVERY_ID,
      status: "QUEUED",
    });
    m.prisma.emailSequence.findMany.mockResolvedValue([
      {
        id: SEQUENCE_ID,
        key: "vip_onboarding",
        triggerConfig: { event: "cmo.waitlist.vip_invited" },
        steps: [{ id: STEP_ID, position: 0, delayMinutes: 60 }],
      },
    ]);
    m.prisma.emailEnrollment.createMany.mockResolvedValue({ count: 1 });
    m.prisma.emailEnrollment.findUnique.mockResolvedValue({
      id: ENROLLMENT_ID,
      nextRunAt: new Date(NOW.getTime() + 60 * 60_000),
    });

    const result = await emitProjectEmailEvent(SCOPE, {
      event: "cmo.waitlist.vip_invited",
      email: "Ada@Example.com",
      name: "Ada",
      idempotencyKey: "vip-evt-1",
      data: { vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_1" },
      dispatchImmediately: false,
    });

    expect(result.subscriberStatus).toBe("ACTIVE");
    expect(result.exitedEnrollments).toBe(1);
    expect(result.queuedDeliveries).toEqual([
      {
        deliveryId: DELIVERY_ID,
        templateId: TEMPLATE_ID,
        templateKey: "cmo_vip_invite",
        status: "QUEUED",
      },
    ]);
    expect(result.enrolledSequences).toHaveLength(1);
    expect(m.prisma.emailEnrollment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [ENROLLMENT_ID] }, status: "ACTIVE" },
        data: expect.objectContaining({
          status: "EXITED",
          exitReason: "event:cmo.waitlist.vip_invited",
        }),
      }),
    );
  });

  it("never reactivates or emails BOUNCED subscribers", async () => {
    m.prisma.newsletterSubscriber.findUnique.mockResolvedValue({
      id: SUBSCRIBER_ID,
      newsletterId: NEWSLETTER_ID,
      email: "bounced@example.com",
      name: null,
      status: "BOUNCED",
    });
    m.prisma.emailEnrollment.findMany.mockResolvedValue([]);
    m.prisma.emailTemplate.findMany.mockResolvedValue([VIP_TEMPLATE]);

    const result = await emitProjectEmailEvent(SCOPE, {
      event: "cmo.waitlist.vip_invited",
      email: "bounced@example.com",
      idempotencyKey: "evt-bounced",
      data: {},
      dispatchImmediately: false,
    });

    expect(result.subscriberStatus).toBe("BOUNCED");
    expect(result.queuedDeliveries).toEqual([]);
    expect(result.enrolledSequences).toEqual([]);
    expect(m.prisma.emailDelivery.createMany).not.toHaveBeenCalled();
  });
});

describe("dispatchEmailDelivery & warmup priority", () => {
  it("defers SEQUENCE sends when inside transactional warmup reserve, while allowing TRANSACTIONAL sends", async () => {
    // Day 1 cap is 50 -> transactional reserve is 10 -> sequence effective cap is 40.
    expect(transactionalWarmupReserve(50)).toBe(10);
    const domain = {
      id: DOMAIN_ID,
      projectId: PROJECT_ID,
      domain: "cmo.xyz",
      fromAddress: "cuso@cmo.xyz",
      status: "VERIFIED",
      warmupStartedAt: NOW,
      warmupPausedAt: null,
      warmupSentOnDayUtc: new Date("2026-12-04T00:00:00.000Z"),
      warmupSentCount: 42,
    };
    m.prisma.newsletterSendingDomain.findUnique.mockResolvedValue(domain);
    m.prisma.emailDelivery.updateMany.mockResolvedValue({ count: 1 });

    // Sequence delivery at 42/50 should be deferred to preserve transactional reserve.
    m.prisma.emailDelivery.findUnique.mockResolvedValueOnce({
      id: DELIVERY_ID,
      newsletterId: NEWSLETTER_ID,
      templateId: TEMPLATE_ID,
      subscriberId: SUBSCRIBER_ID,
      idempotencyKey: "seq-key-1",
      kind: "SEQUENCE",
      variables: { firstName: "Ada" },
      newsletter: NEWSLETTER,
      template: { ...VIP_TEMPLATE, category: "MARKETING" },
      subscriber: {
        id: SUBSCRIBER_ID,
        email: "ada@example.com",
        name: "Ada",
        status: "ACTIVE",
      },
    });
    const seqResult = await dispatchEmailDelivery(DELIVERY_ID);
    expect(seqResult.status).toBe("QUEUED");
    expect(seqResult.deferred).toBe(true);
    expect(m.sendEmail).not.toHaveBeenCalled();

    // Transactional delivery at 42/50 MUST be sent!
    m.prisma.emailDelivery.findUnique.mockResolvedValueOnce({
      id: DELIVERY_ID,
      newsletterId: NEWSLETTER_ID,
      templateId: TEMPLATE_ID,
      subscriberId: SUBSCRIBER_ID,
      idempotencyKey: "tx-key-1",
      kind: "TRANSACTIONAL",
      variables: {
        firstName: "Ada",
        vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_1",
      },
      newsletter: NEWSLETTER,
      template: VIP_TEMPLATE,
      subscriber: {
        id: SUBSCRIBER_ID,
        email: "ada@example.com",
        name: "Ada",
        status: "ACTIVE",
      },
    });
    const txResult = await dispatchEmailDelivery(DELIVERY_ID);
    expect(txResult.status).toBe("SENT");
    expect(txResult.providerMessageId).toBe("re_msg_1");
    expect(m.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Cuso at CMO.XYZ" <cuso@cmo.xyz>',
        to: "ada@example.com",
        tag: "email-transactional",
        idempotencyKey: "tx-key-1",
      }),
    );
    expect(m.pauseIfUnhealthy).toHaveBeenCalledWith(DOMAIN_ID);
  });
});

describe("processEmailEnrollment & sendDueEmailAutomations", () => {
  it("skips a step whose condition is not met and advances enrollment to the next step", async () => {
    m.prisma.emailEnrollment.updateMany.mockResolvedValue({ count: 1 });
    m.prisma.emailEnrollment.findUnique.mockResolvedValue({
      id: ENROLLMENT_ID,
      sequenceId: SEQUENCE_ID,
      subscriberId: SUBSCRIBER_ID,
      status: "ACTIVE",
      currentStepPosition: 0,
      contextData: { sharedOnX: true },
      subscriber: {
        id: SUBSCRIBER_ID,
        email: "ada@example.com",
        status: "ACTIVE",
      },
      sequence: {
        id: SEQUENCE_ID,
        newsletterId: NEWSLETTER_ID,
        status: "ACTIVE",
        quietHours: null,
        steps: [
          {
            id: STEP_ID,
            position: 0,
            delayMinutes: 0,
            templateId: TEMPLATE_ID,
            condition: { ifFieldEmpty: "sharedOnX" },
            template: VIP_TEMPLATE,
          },
          {
            id: "66666666-6666-4666-8666-666666666667",
            position: 1,
            delayMinutes: 1440,
            templateId: TEMPLATE_ID,
            condition: null,
            template: VIP_TEMPLATE,
          },
        ],
      },
    });
    m.prisma.emailDelivery.createMany.mockResolvedValue({ count: 1 });

    await processEmailEnrollment(ENROLLMENT_ID);

    expect(m.prisma.emailDelivery.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ status: "SKIPPED" })],
      }),
    );
    expect(m.prisma.emailEnrollment.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          currentStepPosition: 1,
          nextRunAt: new Date(NOW.getTime() + 1440 * 60_000),
        }),
      }),
    );
  });

  it("processes transactional deliveries before sequence deliveries and enrollments", async () => {
    m.prisma.emailDelivery.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    m.prisma.emailEnrollment.findMany.mockResolvedValueOnce([]);

    await sendDueEmailAutomations();

    expect(m.prisma.emailDelivery.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ kind: "TRANSACTIONAL" }),
      }),
    );
    expect(m.prisma.emailDelivery.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ kind: "SEQUENCE" }),
      }),
    );
    expect(m.prisma.emailEnrollment.findMany).toHaveBeenCalledOnce();
  });

  it("computes template and sequence funnel analytics accurately", async () => {
    m.prisma.emailTemplate.findMany.mockResolvedValue([
      {
        id: TEMPLATE_ID,
        key: "cmo_vip_invite",
        name: "VIP Invite",
        category: "TRANSACTIONAL",
        status: "APPROVED",
      },
    ]);
    m.prisma.emailSequence.findMany.mockResolvedValue([
      {
        id: SEQUENCE_ID,
        key: "waitlist_nurture",
        name: "Waitlist Nurture",
        status: "ACTIVE",
        enrollments: [{ status: "ACTIVE" }, { status: "EXITED" }],
        steps: [
          {
            id: STEP_ID,
            position: 0,
            delayMinutes: 0,
            templateId: TEMPLATE_ID,
            template: {
              id: TEMPLATE_ID,
              key: "cmo_vip_invite",
              name: "VIP Invite",
            },
          },
        ],
      },
    ]);
    m.prisma.emailDelivery.findMany.mockResolvedValue([
      {
        id: DELIVERY_ID,
        templateId: TEMPLATE_ID,
        stepId: STEP_ID,
        subscriberId: SUBSCRIBER_ID,
        status: "SENT",
        events: [
          { type: "DELIVERED", subscriberId: SUBSCRIBER_ID },
          { type: "OPENED", subscriberId: SUBSCRIBER_ID },
          { type: "CLICKED", subscriberId: SUBSCRIBER_ID },
        ],
      },
    ]);

    const analytics = await getEmailAutomationAnalytics(SCOPE, {
      from: "2026-12-01",
      to: "2026-12-04",
    });

    expect(analytics.totals).toMatchObject({
      sent: 1,
      delivered: 1,
      uniqueOpens: 1,
      uniqueClicks: 1,
      openRate: 1,
      clickRate: 1,
    });
    expect(analytics.sequences[0]?.enrollments).toEqual({
      total: 2,
      active: 1,
      completed: 0,
      exited: 1,
      paused: 0,
      failed: 0,
    });
    expect(analytics.sequences[0]?.steps[0]).toMatchObject({
      sent: 1,
      delivered: 1,
      openRate: 1,
      clickRate: 1,
    });
  });
});
