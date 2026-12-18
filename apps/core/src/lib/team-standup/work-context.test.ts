import type {
  SokoBotCalendarEvent,
  SokoBotInboxMessage,
} from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  activeIntegrationsMock,
  askSmallModelMock,
  fetchCalendarMock,
  fetchInboxMock,
  logEmitMock,
  recordCoreWarningMock,
  triageMailMock,
} = vi.hoisted(() => ({
  activeIntegrationsMock: vi.fn(),
  askSmallModelMock: vi.fn(),
  fetchCalendarMock: vi.fn(),
  fetchInboxMock: vi.fn(),
  logEmitMock: vi.fn(),
  recordCoreWarningMock: vi.fn(),
  triageMailMock: vi.fn(),
}));

vi.mock("@/lib/evlog", () => ({
  recordCoreWarning: recordCoreWarningMock,
}));

vi.mock("@/lib/soko-bot/mail-triage", () => ({
  triageMail: triageMailMock,
}));

vi.mock("@/lib/soko-bot/small-model", () => ({
  askSmallModel: askSmallModelMock,
}));

vi.mock("@/services/connected-calendar-events", async () => {
  const { botCalendarReads } = await import("@/test/bot-calendar-reads");
  return {
    connectedCalendarEvents: {
      readForBot: botCalendarReads(activeIntegrationsMock, fetchCalendarMock),
    },
  };
});
vi.mock("@/services/soko-bot-integrations.service", () => ({
  activeIntegrationsForBot: activeIntegrationsMock,
  fetchCalendarEvents: fetchCalendarMock,
  fetchInboxMessages: fetchInboxMock,
}));

import type { TriagedMail } from "@/lib/soko-bot/mail-triage";
import {
  collectOwnerWorkContext,
  distillWorkContext,
  filterWorkCalendarEvents,
  filterWorkInboxMessages,
} from "./work-context";

const NOW = new Date("2026-12-02T08:30:00.000Z");

function calendarEvent(
  overrides: Partial<SokoBotCalendarEvent> = {},
): SokoBotCalendarEvent {
  return {
    provider: "googlecalendar",
    id: "evt_1",
    title: "Partner call with Acme on pilot rollout",
    startsAt: "2026-12-02T09:00:00.000Z", // 10:00 Europe/Berlin
    endsAt: "2026-12-02T09:45:00.000Z",
    allDay: false,
    location: null,
    attendees: ["Alice <alice@acme.com>", "bob@gmail.com"],
    organizer: "Owner <owner@studio.io>",
    description: "Private zoom notes and dial-in PIN 994411",
    link: "https://calendar.google.com/event?eid=123",
    joinUrl: "https://meet.google.com/abc-defg-hij",
    ...overrides,
  };
}

function inboxMessage(
  overrides: Partial<SokoBotInboxMessage> = {},
): SokoBotInboxMessage {
  return {
    provider: "gmail",
    id: "msg_1",
    threadId: "thr_1",
    from: "Dana <dana@acme.com>",
    to: ["owner@studio.io"],
    subject: "Re: Q4 launch deck and pilot onboarding",
    snippet:
      "Can we review https://secret.acme.com/doc ref #44 for $15,000 before Thursday? Reply to dana@acme.com.",
    receivedAt: "2026-12-02T07:00:00.000Z",
    unread: true,
    labels: ["INBOX", "UNREAD"],
    ...overrides,
  };
}

describe("filterWorkCalendarEvents", () => {
  it("keeps today's work meetings in local HH:mm and strips URLs, PINs, descriptions, and personal emails", () => {
    const filtered = filterWorkCalendarEvents(
      [
        calendarEvent({
          title:
            "Partner call with Acme on pilot rollout https://zoom.us/j/123 PIN: 8821 +1 555-234-5678 owner@gmail.com",
        }),
        calendarEvent({
          id: "evt_checkin",
          title: "Team check-in & Personal assistant launch sync",
          startsAt: "2026-12-02T13:30:00.000Z",
          attendees: [
            "Room <room@resource.calendar.google.com>",
            "Sam <sam@acme.com>",
          ],
        }),
      ],
      "Europe/Berlin",
      NOW,
    );

    expect(filtered).toEqual([
      {
        time: "10:00",
        title: "Partner call with Acme on pilot rollout",
        participants: ["Alice (acme.com)", "Owner (studio.io)"],
      },
      {
        time: "14:30",
        title: "Team check-in & Personal assistant launch sync",
        participants: ["Sam (acme.com)", "Owner (studio.io)"],
      },
    ]);
    expect(JSON.stringify(filtered)).not.toContain("zoom.us");
    expect(JSON.stringify(filtered)).not.toContain("994411");
    expect(JSON.stringify(filtered)).not.toContain("bob@gmail.com");
    expect(JSON.stringify(filtered)).not.toContain("owner@gmail.com");
  });

  it("drops private, confidential, cancelled, declined, and personal/health/travel calendar events", () => {
    const filtered = filterWorkCalendarEvents(
      [
        calendarEvent({ id: "p1", visibility: "private", title: "1:1 Chat" }),
        calendarEvent({
          id: "p2",
          visibility: "confidential",
          title: "Board Update",
        }),
        calendarEvent({ id: "p3", declined: true, title: "Declined Sync" }),
        calendarEvent({ id: "p4", status: "cancelled", title: "Old Sync" }),
        calendarEvent({
          id: "p5",
          eventType: "outOfOffice",
          title: "Not working",
        }),
        calendarEvent({ id: "p6", eventType: "birthday", title: "Anna" }),
        calendarEvent({ id: "p7", title: "Dentist appointment" }),
        calendarEvent({ id: "p8", title: "Doctor follow-up" }),
        calendarEvent({ id: "p9", title: "Therapy session" }),
        calendarEvent({ id: "p10", title: "Morning gym workout" }),
        calendarEvent({ id: "p11", title: "School pickup for kids" }),
        calendarEvent({ id: "p12", title: "OOO / PTO vacation day" }),
        calendarEvent({ id: "p13", title: "Flight to Berlin" }),
        calendarEvent({ id: "p14", title: "Hotel check-in" }),
        calendarEvent({ id: "p15", title: "Salary and PIP review" }),
        calendarEvent({
          id: "p16",
          startsAt: "2026-12-03T10:00:00.000Z",
          title: "Tomorrow call",
        }),
      ],
      "Europe/Berlin",
      NOW,
    );

    expect(filtered).toEqual([]);
  });

  it("checks all-day events against local YYYY-MM-DD in timeZone across UTC+ and UTC- boundaries", () => {
    // 2026-12-03T02:00Z is 2026-12-02 18:00 in America/Los_Angeles (UTC-8) and 2026-12-03 11:00 in Asia/Tokyo (UTC+9).
    const boundaryNow = new Date("2026-12-03T02:00:00.000Z");
    const events: SokoBotCalendarEvent[] = [
      calendarEvent({
        id: "allday_dec01",
        allDay: true,
        startsAt: "2026-12-01T00:00:00.000Z",
        endsAt: "2026-12-02T00:00:00.000Z",
        title: "Dec 1 Conference",
      }),
      calendarEvent({
        id: "allday_dec02",
        allDay: true,
        startsAt: "2026-12-02T00:00:00.000Z",
        endsAt: "2026-12-03T00:00:00.000Z",
        title: "Dec 2 Workshop",
      }),
      calendarEvent({
        id: "allday_dec03",
        allDay: true,
        startsAt: "2026-12-03T00:00:00.000Z",
        endsAt: "2026-12-04T00:00:00.000Z",
        title: "Dec 3 Summit",
      }),
      calendarEvent({
        id: "allday_multi",
        allDay: true,
        startsAt: "2026-12-02T00:00:00.000Z",
        endsAt: "2026-12-05T00:00:00.000Z",
        title: "Partner Sprint Days",
      }),
    ];

    expect(
      filterWorkCalendarEvents(events, "America/Los_Angeles", boundaryNow).map(
        (item) => ({ time: item.time, title: item.title }),
      ),
    ).toEqual([
      { time: "all-day", title: "Dec 2 Workshop" },
      { time: "all-day", title: "Partner Sprint Days" },
    ]);

    expect(
      filterWorkCalendarEvents(events, "Asia/Tokyo", boundaryNow).map(
        (item) => ({ time: item.time, title: item.title }),
      ),
    ).toEqual([
      { time: "all-day", title: "Dec 3 Summit" },
      { time: "all-day", title: "Partner Sprint Days" },
    ]);
  });

  it("drops events with sensitive organizers/attendees and scrubs code-first currency, Zoom IDs, and German/Spanish private terms", () => {
    const filtered = filterWorkCalendarEvents(
      [
        calendarEvent({
          id: "cal_keep",
          title:
            "Pilot sync EUR 1,200 USD 50k CHF 10,000 Meeting ID: 842 193 0041 with Acme",
        }),
        calendarEvent({
          id: "cal_clinic_org",
          title: "Check-in call",
          organizer: "Downtown Clinic <care@clinic.example>",
        }),
        calendarEvent({
          id: "cal_doc_att",
          title: "Quick follow-up",
          attendees: ["Dr. Weber <weber@practice.de>"],
        }),
        calendarEvent({ id: "cal_arzt", title: "Arzt Termin" }),
        calendarEvent({ id: "cal_zahnarzt", title: "Zahnarzt Kontrolle" }),
        calendarEvent({ id: "cal_urlaub", title: "Urlaub Planung" }),
        calendarEvent({ id: "cal_privat", title: "Privat Termin" }),
        calendarEvent({ id: "cal_geburtstag", title: "Geburtstag Oma" }),
        calendarEvent({ id: "cal_medico", title: "Cita médico" }),
        calendarEvent({ id: "cal_vacaciones", title: "Vacaciones diciembre" }),
      ],
      "Europe/Berlin",
      NOW,
    );

    expect(filtered).toEqual([
      {
        time: "10:00",
        title: "Pilot sync with Acme",
        participants: ["Alice (acme.com)", "Owner (studio.io)"],
      },
    ]);
  });
});

describe("filterWorkInboxMessages", () => {
  it("keeps ONLY URGENT and NOTABLE non-sensitive work mail with capped sanitized snippets", () => {
    const triaged: TriagedMail[] = [
      {
        message: inboxMessage(),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "urgent_work",
          from: "maya@customer.io",
          subject: "Urgent: pilot timeline question",
          snippet: `${"Need your sign-off on pilot milestones. ".repeat(8)}Visit https://customer.io/a`,
        }),
        tag: "URGENT",
        probability: 0.95,
        matchesRule: true,
      },
      {
        message: inboxMessage({
          id: "bulk_mail",
          subject: "Acme update",
        }),
        tag: "BULK",
        probability: 0.8,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "null_tag",
          subject: "Untriaged thread",
        }),
        tag: null,
        probability: null,
        matchesRule: false,
      },
    ];

    const filtered = filterWorkInboxMessages(triaged);
    expect(filtered).toHaveLength(2);
    expect(filtered[0]).toEqual({
      sender: "Dana (acme.com)",
      subject: "Re: Q4 launch deck and pilot onboarding",
      snippet: "Can we review ref #44 for before Thursday? Reply to .",
    });
    expect(filtered[0]?.snippet).not.toContain("https://");
    expect(filtered[0]?.snippet).not.toContain("$15,000");
    expect(filtered[0]?.snippet).not.toContain("dana@acme.com");
    expect(filtered[1]?.sender).toBe("customer.io");
    expect(filtered[1]?.snippet.length).toBeLessThanOrEqual(200);
  });

  it("deterministically drops newsletters, OTPs, receipts, payroll/HR, medical, legal/NDA/M&A, and travel mail even when tagged URGENT", () => {
    const sensitiveSubjects = [
      "Your 2FA verification code is 492019",
      "Reset your password immediately",
      "Security alert: new sign-in from Chrome",
      "Monthly newsletter - unsubscribe here",
      "Invoice #1042 from Stripe",
      "Receipt for your payment",
      "Payroll run & employee salary adjustments",
      "Confidential: HR termination and PIP notice",
      "Medical insurance claim #7712",
      "Signed NDA & M&A term sheet review",
      "Cap table & equity option grant update",
      "Personal finance & bank statement ready",
      "Tax return W-2 document available",
      "Flight confirmation LH402 & hotel reservation",
      "Re: Accepted: Weekly sync",
      "Automatic reply: Out of office",
    ];

    const triaged: TriagedMail[] = [
      ...sensitiveSubjects.map((subject, idx) => ({
        message: inboxMessage({ id: `sens_${idx}`, subject }),
        tag: "URGENT" as const,
        probability: 0.99,
        matchesRule: false,
      })),
      {
        message: inboxMessage({
          id: "promo",
          labels: ["INBOX", "CATEGORY_PROMOTIONS"],
          subject: "Partner event",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "noreply",
          from: "No-Reply <noreply@acme.com>",
          subject: "Product update",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "sendgrid",
          from: "Alerts <updates@sendgrid.net>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "sendgrid_sub",
          from: "Alerts <updates@em.sendgrid.net>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "linkedin_sub",
          from: "Digest <notify@mailer.linkedin.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "plus_tag",
          from: "No-Reply <noreply+promo@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "donotreply",
          from: "Acme <donotreply@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "noreply_dash",
          from: "Ops <noreply-ops@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "no_reply_dash",
          from: "Ops <no-reply-alerts@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "billing_noreply",
          from: "Billing <billing-noreply@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "account_security",
          from: "Security <account-security@acme.com>",
          subject: "Pilot onboarding",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "clinic_sender",
          from: "Downtown Dental Clinic <appointments@downtowncare.example>",
          subject: "Appointment confirmation for Thursday",
          snippet: "Please arrive 10 minutes early.",
        }),
        tag: "URGENT",
        probability: 0.95,
        matchesRule: false,
      },
      {
        message: inboxMessage({
          id: "hr_sender",
          from: "People & HR Team <people@acme.com>",
          subject: "Quick chat on Friday",
          snippet: "Can we connect briefly?",
        }),
        tag: "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      },
      ...[
        "Gehalt Dezember Abrechnung",
        "Rechnung Nr. 402",
        "Kündigung Arbeitsvertrag",
        "Vertraulich: Abstimmung",
        "Privat: Rückruf",
        "Arzt Befundbericht",
        "Cita médico jueves",
        "Nómina de noviembre",
        "Factura pendiente #22",
        "Vacaciones de navidad",
      ].map((subject, idx) => ({
        message: inboxMessage({ id: `intl_${idx}`, subject }),
        tag: "URGENT" as const,
        probability: 0.95,
        matchesRule: false,
      })),
      {
        message: inboxMessage({
          id: "spam_label",
          labels: ["SPAM"],
          subject: "Pilot onboarding",
        }),
        tag: "URGENT",
        probability: 0.95,
        matchesRule: false,
      },
    ];

    expect(filterWorkInboxMessages(triaged)).toEqual([]);
  });
});

describe("distillWorkContext and collectOwnerWorkContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    triageMailMock.mockResolvedValue({
      mail: [],
      failed: false,
      costUsd: 0,
      log: { emit: logEmitMock },
    });
  });

  it("skips askSmallModel when there are no pre-filtered calendar or email items", async () => {
    const result = await distillWorkContext({
      ownerName: "Ada",
      timeZone: "Europe/Berlin",
      calendar: [],
      mail: [],
    });

    expect(result).toEqual({
      calls: [],
      emailTopics: [],
      needs: [],
      costUsd: 0,
    });
    expect(askSmallModelMock).not.toHaveBeenCalled();
  });

  it("drops a meeting whose organizer alone is sensitive, which the stored copy does not keep", async () => {
    activeIntegrationsMock.mockImplementation(
      async (_botId: string, kind: string) =>
        kind === "calendar" ? [{ provider: { id: "googlecalendar" } }] : [],
    );
    fetchCalendarMock.mockResolvedValue([
      calendarEvent({
        id: "cal_clinic_org",
        title: "Check-in call",
        organizer: "Downtown Clinic <care@clinic.example>",
      }),
    ]);
    fetchInboxMock.mockResolvedValue([]);

    const result = await collectOwnerWorkContext({
      sokoBotId: "bot_1",
      ownerName: "Ada",
      timeZone: "Europe/Berlin",
      now: NOW,
    });

    expect(askSmallModelMock).not.toHaveBeenCalled();
    expect(result.calls).toEqual([]);
  });

  it("pre-filters sensitive mail before calling triageMail, scrubs model output, and accounts for triage cost", async () => {
    activeIntegrationsMock.mockImplementation(
      async (_botId: string, kind: string) => [
        { provider: { id: kind === "calendar" ? "googlecalendar" : "gmail" } },
      ],
    );
    fetchCalendarMock.mockResolvedValue([calendarEvent()]);
    const safeMail = inboxMessage();
    const bulkSafeCandidate = inboxMessage({
      id: "msg_cold_pitch",
      from: "Sam <sam@agency.example>",
      subject: "Quick partnership idea",
      snippet: "Would love to introduce our agency services.",
    });
    const secretMail = inboxMessage({
      id: "msg_otp",
      subject: "Your OTP verification code 992100",
    });
    const clinicMail = inboxMessage({
      id: "msg_clinic",
      from: "Dr. Meyer Clinic <hello@meyermedical.de>",
      subject: "Appointment tomorrow",
    });
    fetchInboxMock.mockResolvedValue([
      safeMail,
      bulkSafeCandidate,
      secretMail,
      clinicMail,
    ]);
    triageMailMock.mockImplementation(async ({ mail }) => ({
      mail: mail.map((message: SokoBotInboxMessage) => ({
        message,
        tag: message.id === "msg_cold_pitch" ? "BULK" : "NOTABLE",
        probability: 0.9,
        matchesRule: false,
      })),
      failed: false,
      costUsd: 0.0004,
      log: { emit: logEmitMock },
    }));
    askSmallModelMock.mockResolvedValue({
      output: {
        calls: [
          "10:00 Partner call with Acme on pilot rollout https://meet.google.com/abc",
        ],
        emailTopics: [
          "following up with Acme on pilot onboarding for $15,000 EUR 1,200 Meeting ID: 842 193 0041",
          "discussing NDA signing with Legal",
          "reviewing Gehalt & Vacaciones plans",
        ],
        needs: ["Acme pilot rollout"],
      },
      costUsd: 0.0025,
    });

    const result = await collectOwnerWorkContext({
      sokoBotId: "bot_1",
      ownerName: "Ada",
      timeZone: "Europe/Berlin",
      now: NOW,
    });

    expect(triageMailMock).toHaveBeenCalledTimes(1);
    const triagedInput = triageMailMock.mock.calls[0]?.[0] as {
      mail: SokoBotInboxMessage[];
    };
    expect(triagedInput.mail.map((m) => m.id)).toEqual([
      "msg_1",
      "msg_cold_pitch",
    ]);
    expect(triagedInput.mail[0]?.snippet).not.toContain("$15,000");
    expect(triagedInput.mail[0]?.snippet).not.toContain("dana@acme.com");

    expect(logEmitMock).toHaveBeenCalledTimes(1);
    const smallModelArg = askSmallModelMock.mock.calls[0]?.[0];
    expect(smallModelArg.prompt).not.toContain("OTP");
    expect(smallModelArg.prompt).not.toContain("clinic");
    expect(smallModelArg.prompt).not.toContain("cold_pitch");
    expect(smallModelArg.prompt).not.toContain("agency services");
    expect(smallModelArg.prompt).not.toContain("994411");
    expect(smallModelArg.prompt).not.toContain("bob@gmail.com");
    expect(result).toEqual({
      calls: ["10:00 Partner call with Acme on pilot rollout"],
      emailTopics: ["following up with Acme on pilot onboarding for"],
      needs: ["Acme pilot rollout"],
      costUsd: expect.closeTo(0.0029, 10),
    });
  });

  it("skips triageMail completely when all inbox candidates are filtered by Layer 1", async () => {
    activeIntegrationsMock.mockImplementation(
      async (_botId: string, kind: string) => [
        { provider: { id: kind === "calendar" ? "googlecalendar" : "gmail" } },
      ],
    );
    fetchCalendarMock.mockResolvedValue([]);
    fetchInboxMock.mockResolvedValue([
      inboxMessage({
        id: "spam_only",
        labels: ["SPAM"],
        subject: "Deal",
      }),
      inboxMessage({
        id: "noreply_only",
        from: "Notifications <billing-noreply@acme.com>",
        subject: "Update",
      }),
      inboxMessage({
        id: "medical_only",
        from: "Downtown Clinic <care@clinic.de>",
        subject: "Confirmation",
      }),
    ]);

    const result = await collectOwnerWorkContext({
      sokoBotId: "bot_1",
      ownerName: "Ada",
      timeZone: "Europe/Berlin",
      now: NOW,
    });

    expect(triageMailMock).not.toHaveBeenCalled();
    expect(askSmallModelMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      calls: [],
      emailTopics: [],
      needs: [],
      costUsd: 0,
    });
  });

  it("fails safely when integrations or askSmallModel throw without leaking raw content to logs", async () => {
    activeIntegrationsMock.mockImplementation(
      async (_botId: string, kind: string) => [
        { provider: { id: kind === "calendar" ? "googlecalendar" : "gmail" } },
      ],
    );
    fetchCalendarMock.mockRejectedValue(
      new Error("Calendar down: Private medical appointment token=secret"),
    );
    fetchInboxMock.mockResolvedValue([inboxMessage()]);
    triageMailMock.mockResolvedValue({
      mail: [
        {
          message: inboxMessage(),
          tag: "NOTABLE",
          probability: 0.85,
          matchesRule: false,
        },
      ],
      failed: false,
      costUsd: 0.0004,
      log: { emit: logEmitMock },
    });
    askSmallModelMock.mockRejectedValue(
      new Error("AI_APICallError raw email body: secret quote"),
    );

    const result = await collectOwnerWorkContext({
      sokoBotId: "bot_1",
      ownerName: "Ada",
      timeZone: "Europe/Berlin",
      now: NOW,
    });

    expect(result).toEqual({
      calls: [],
      emailTopics: [],
      needs: [],
      costUsd: 0.0004,
    });
    expect(recordCoreWarningMock).toHaveBeenCalledTimes(2);
    const loggedText = JSON.stringify(recordCoreWarningMock.mock.calls);
    expect(loggedText).not.toContain("medical appointment");
    expect(loggedText).not.toContain("secret quote");
  });
});
