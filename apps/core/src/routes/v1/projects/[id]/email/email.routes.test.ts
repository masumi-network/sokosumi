import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

import mountProjectEmailAutomationRoutes from "./routes";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const NEWSLETTER_ID = "33333333-3333-4333-8333-333333333333";
const TEMPLATE_ID = "44444444-4444-4444-8444-444444444444";
const SEQUENCE_ID = "55555555-5555-4555-8555-555555555555";
const STEP_ID = "66666666-6666-4666-8666-666666666666";
const SUBSCRIBER_ID = "77777777-7777-4777-8777-777777777777";
const DELIVERY_ID = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-12-04T12:00:00.000Z");

const m = vi.hoisted(() => ({
  authContext: null as AuthenticationContext | null,
  listEmailTemplates: vi.fn(),
  createEmailTemplate: vi.fn(),
  getEmailTemplate: vi.fn(),
  updateEmailTemplate: vi.fn(),
  deleteEmailTemplate: vi.fn(),
  previewEmailTemplate: vi.fn(),
  testSendEmailTemplate: vi.fn(),
  listEmailSequences: vi.fn(),
  createEmailSequence: vi.fn(),
  getEmailSequence: vi.fn(),
  updateEmailSequence: vi.fn(),
  deleteEmailSequence: vi.fn(),
  setEmailSequenceSteps: vi.fn(),
  activateEmailSequence: vi.fn(),
  pauseEmailSequence: vi.fn(),
  listEmailSequenceEnrollments: vi.fn(),
  enrollSubscriberInSequence: vi.fn(),
  exitEmailEnrollment: vi.fn(),
  emitProjectEmailEvent: vi.fn(),
  getEmailAutomationAnalytics: vi.fn(),
}));

vi.mock("@/helpers/coworker-user-context-binding", () => ({
  requireAuthorizedUserContext: vi.fn(async () => ({
    userId: "user-1",
    organizationId: "org-any-workspace",
  })),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: createMiddleware(async (c, next) => {
      if (!m.authContext) {
        return c.json({ error: "Unauthorized" }, 401);
      }
      c.set("authContext", m.authContext);
      await next();
    }),
  };
});

vi.mock("@/services/email-templates.service", () => ({
  listEmailTemplates: m.listEmailTemplates,
  createEmailTemplate: m.createEmailTemplate,
  getEmailTemplate: m.getEmailTemplate,
  updateEmailTemplate: m.updateEmailTemplate,
  deleteEmailTemplate: m.deleteEmailTemplate,
  previewEmailTemplate: m.previewEmailTemplate,
  testSendEmailTemplate: m.testSendEmailTemplate,
}));

vi.mock("@/services/email-sequences.service", () => ({
  listEmailSequences: m.listEmailSequences,
  createEmailSequence: m.createEmailSequence,
  getEmailSequence: m.getEmailSequence,
  updateEmailSequence: m.updateEmailSequence,
  deleteEmailSequence: m.deleteEmailSequence,
  setEmailSequenceSteps: m.setEmailSequenceSteps,
  activateEmailSequence: m.activateEmailSequence,
  pauseEmailSequence: m.pauseEmailSequence,
  listEmailSequenceEnrollments: m.listEmailSequenceEnrollments,
  enrollSubscriberInSequence: m.enrollSubscriberInSequence,
  exitEmailEnrollment: m.exitEmailEnrollment,
}));

vi.mock("@/services/email-events.service", () => ({
  emitProjectEmailEvent: m.emitProjectEmailEvent,
}));

vi.mock("@/services/email-automations-send.service", () => ({
  getEmailAutomationAnalytics: m.getEmailAutomationAnalytics,
}));

const TEMPLATE_ROW = {
  id: TEMPLATE_ID,
  newsletterId: NEWSLETTER_ID,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  key: "cmo_vip_invite",
  name: "VIP Invite",
  category: "TRANSACTIONAL",
  triggerEvent: "cmo.waitlist.vip_invited",
  subjectTemplate: "Welcome {{firstName}}",
  previewTextTemplate: "Claim your invite",
  template: "BUTTONS",
  content: [{ type: "button", label: "Join", url: "{{vipInviteUrl}}" }],
  status: "APPROVED",
  approvedByUserId: "user-1",
  approvedAt: NOW,
  revision: 0,
  createdAt: NOW,
  updatedAt: NOW,
};

const SEQUENCE_ROW = {
  id: SEQUENCE_ID,
  newsletterId: NEWSLETTER_ID,
  projectId: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  key: "waitlist_nurture",
  name: "Waitlist Nurture",
  description: "5-step nurture",
  status: "ACTIVE",
  triggerType: "EVENT",
  triggerConfig: { event: "cmo.waitlist.joined" },
  stopConditions: [{ event: "cmo.waitlist.vip_invited" }],
  quietHours: null,
  approvedByUserId: "user-1",
  approvedAt: NOW,
  revision: 1,
  stepCount: 1,
  activeEnrollmentCount: 1,
  steps: [
    {
      id: STEP_ID,
      sequenceId: SEQUENCE_ID,
      position: 0,
      delayMinutes: 0,
      templateId: TEMPLATE_ID,
      templateKey: "cmo_vip_invite",
      templateName: "VIP Invite",
      templateStatus: "APPROVED",
      condition: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  enrollmentCounts: {
    ACTIVE: 1,
    COMPLETED: 0,
    EXITED: 0,
    PAUSED: 0,
    FAILED: 0,
  },
  createdAt: NOW,
  updatedAt: NOW,
};

function buildApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "email_routes_test");
    c.set("workspaceContext", {
      workspaceId: WORKSPACE_ID,
      userId: null,
      organizationId: "org-any-workspace",
    });
    await next();
  });
  app.onError(errorHandler);
  mountProjectEmailAutomationRoutes(app);
  return app;
}

beforeEach(() => {
  vi.resetAllMocks();
  m.authContext = {
    actor: "user",
    userId: "user-1",
    organizationId: "org-any-workspace",
    role: "user",
  };
  m.createEmailTemplate.mockResolvedValue(TEMPLATE_ROW);
  m.listEmailTemplates.mockResolvedValue({
    templates: [TEMPLATE_ROW],
    pagination: { cursor: null, limit: 20, total: 1, nextCursor: null },
  });
  m.previewEmailTemplate.mockResolvedValue({
    subject: "Welcome Ada",
    previewText: "Claim your invite",
    html: "<html>Welcome Ada</html>",
    text: "Welcome Ada",
    variables: ["firstName", "vipInviteUrl"],
  });
  m.createEmailSequence.mockResolvedValue(SEQUENCE_ROW);
  m.activateEmailSequence.mockResolvedValue(SEQUENCE_ROW);
  m.emitProjectEmailEvent.mockResolvedValue({
    event: "cmo.waitlist.vip_invited",
    subscriberId: SUBSCRIBER_ID,
    subscriberStatus: "ACTIVE",
    queuedDeliveries: [
      {
        deliveryId: DELIVERY_ID,
        templateId: TEMPLATE_ID,
        templateKey: "cmo_vip_invite",
        status: "SENT",
      },
    ],
    enrolledSequences: [],
    exitedEnrollments: 1,
  });
  m.getEmailAutomationAnalytics.mockResolvedValue({
    from: "2026-11-05",
    to: "2026-12-04",
    totals: {
      queued: 0,
      sent: 10,
      skipped: 0,
      failed: 0,
      delivered: 10,
      uniqueOpens: 6,
      uniqueClicks: 3,
      bounces: 0,
      complaints: 0,
      openRate: 0.6,
      clickRate: 0.3,
    },
    templates: [],
    sequences: [],
  });
});

describe("Project Email Automation /v1 routes", () => {
  it("creates, lists, and previews templates for any workspace without a beta gate", async () => {
    const app = buildApp();

    const createRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/templates`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "cmo_vip_invite",
          name: "VIP Invite",
          category: "TRANSACTIONAL",
          triggerEvent: "cmo.waitlist.vip_invited",
          subjectTemplate: "Welcome {{firstName}}",
          template: "BUTTONS",
          content: [{ type: "button", label: "Join", url: "{{vipInviteUrl}}" }],
        }),
      },
    );
    expect(createRes.status).toBe(201);
    expect((await createRes.json()).data).toMatchObject({
      id: TEMPLATE_ID,
      status: "APPROVED",
    });

    const listRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/templates`,
    );
    expect(listRes.status).toBe(200);
    expect((await listRes.json()).data).toHaveLength(1);

    const previewRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/templates/preview`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId: TEMPLATE_ID,
          variables: { firstName: "Ada" },
        }),
      },
    );
    expect(previewRes.status).toBe(200);
    expect((await previewRes.json()).data.subject).toBe("Welcome Ada");
  });

  it("creates and activates sequences, emits events, and returns analytics", async () => {
    const app = buildApp();

    const createSeqRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/sequences`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "waitlist_nurture",
          name: "Waitlist Nurture",
          triggerType: "EVENT",
          triggerConfig: { event: "cmo.waitlist.joined" },
          stopConditions: [{ event: "cmo.waitlist.vip_invited" }],
          steps: [{ delayMinutes: 0, templateId: TEMPLATE_ID }],
        }),
      },
    );
    expect(createSeqRes.status).toBe(201);

    const activateRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/sequences/${SEQUENCE_ID}/activate`,
      { method: "POST" },
    );
    expect(activateRes.status).toBe(200);
    expect((await activateRes.json()).data.status).toBe("ACTIVE");

    const eventRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/events`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "cmo.waitlist.vip_invited",
          email: "ada@example.com",
          idempotencyKey: "vip-1",
          data: { vipInviteUrl: "https://www.cmo.xyz/invite/?token=vip_1" },
        }),
      },
    );
    expect(eventRes.status).toBe(200);
    expect((await eventRes.json()).data).toMatchObject({
      exitedEnrollments: 1,
      queuedDeliveries: [{ templateKey: "cmo_vip_invite", status: "SENT" }],
    });

    const analyticsRes = await app.request(
      `http://localhost/${PROJECT_ID}/email/analytics`,
    );
    expect(analyticsRes.status).toBe(200);
    expect((await analyticsRes.json()).data.totals.openRate).toBe(0.6);
  });

  it("rejects shared Soko Bots accessing a project outside their scope", async () => {
    m.authContext = {
      actor: "sokoBot",
      sokoBotId: "bot-1",
      workspaceId: WORKSPACE_ID,
      scope: "project",
      projectId: "99999999-9999-4999-8999-999999999998",
      organizationId: "org-any-workspace",
    } as unknown as AuthenticationContext;
    const app = buildApp();
    const res = await app.request(
      `http://localhost/${PROJECT_ID}/email/templates`,
    );
    expect(res.status).toBe(403);
  });
});
