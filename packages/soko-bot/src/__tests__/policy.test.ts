import { describe, expect, it } from "vitest";

import {
  capabilitiesForClassification,
  exceedsUnattendedHireBudget,
  isSokoBotNewsletterCapability,
  limitSokoBotWrites,
  SOKO_BOT_BOT_TO_BOT_CAPABILITIES,
  SOKO_BOT_NEWSLETTER_CAPABILITIES,
  SOKO_BOT_ROUTE_CAPABILITIES,
  SOKO_BOT_ROUTES,
  SOKO_BOT_TAINTED_OWN_POST_CAPABILITIES,
  SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES,
  SOKO_BOT_TAINTED_OWNER_UNSENT_POST_CAPABILITIES,
  SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES,
  SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES,
} from "../policy.js";
import {
  applyVersionCapabilities,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  SOKO_BOT_VERSIONS,
  sokoBotAllowsTaintedOwnerPostOps,
} from "../versions/index.js";

const ADS_WRITES = [
  "create_ad_campaign",
  "update_ad_campaign",
  "edit_ad_campaign",
  "delete_ad_campaign",
] as const;

describe("Soko Bot route capability ceilings", () => {
  it.each([
    "MEMORY",
    "SCHEDULE",
    "CHAT",
    "FILE",
    "INTEGRATION",
    "ADS",
  ] as const)("does not grant task writes to %s requests", (writeScope) => {
    const capabilities = capabilitiesForClassification({
      schemaVersion: 1,
      route: "MANAGE_WORK",
      writeScope,
      confidence: 1,
      rationaleSummary: "explicit",
      requestedOutcome: "change",
      candidateProjectIds: [],
      candidateCoworkerIds: [],
      candidateAgentIds: [],
      requiresApproval: false,
      requiresClarification: false,
    });
    for (const capability of [
      "create_task",
      "update_task",
      "archive_task",
      "assign_task",
      "hire_agent",
    ])
      expect(capabilities).not.toContain(capability);
    expect(capabilities).toContain("get_task_status");
  });
  it("lets a file request make a Files table, not only a text file", () => {
    const capabilities = capabilitiesForClassification({
      schemaVersion: 1,
      route: "MANAGE_WORK",
      writeScope: "FILE",
      confidence: 1,
      rationaleSummary: "explicit",
      requestedOutcome: "make a comparison table",
      candidateProjectIds: [],
      candidateCoworkerIds: [],
      candidateAgentIds: [],
      requiresApproval: false,
      requiresClarification: false,
    });
    expect(capabilities).toContain("upload_file");
    expect(capabilities).toContain("create_table");
    expect(capabilities).toContain("write_table_rows");
  });

  it("lets a social request save chat images for its posts", () => {
    const capabilities = capabilitiesForClassification({
      schemaVersion: 1,
      route: "MANAGE_WORK",
      writeScope: "SOCIAL",
      confidence: 1,
      rationaleSummary: "explicit",
      requestedOutcome: "schedule posts with these screenshots",
      candidateProjectIds: [],
      candidateCoworkerIds: [],
      candidateAgentIds: [],
      requiresApproval: false,
      requiresClarification: false,
    });
    expect(capabilities).toContain("create_social_post");
    expect(capabilities).toContain("upload_file");
    expect(capabilities).not.toContain("create_task");
  });

  it("offers no approval-card tool on any route", () => {
    // Bots act, or ask in chat; nothing waits on an owner card.
    for (const capabilities of Object.values(SOKO_BOT_ROUTE_CAPABILITIES))
      expect(capabilities as readonly string[]).not.toContain(
        "request_user_decision",
      );
  });

  it("keeps ambiguous routes read-only", () => {
    for (const route of ["DIRECT_RESPONSE", "CLARIFY", "MIXED"] as const) {
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain("create_task");
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain("hire_agent");
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain("update_memory");
    }
  });

  it("reads the Project's ad accounts, campaigns, targeting and Market keywords on every owner route", () => {
    for (const route of SOKO_BOT_ROUTES)
      for (const read of [
        "list_ad_accounts",
        "list_ad_campaigns",
        "find_ad_targeting",
        "get_market_keywords",
        "get_ad_campaign",
      ] as const) {
        expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).toContain(read);
        expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).not.toContain(read);
        expect(
          SOKO_BOT_BOT_TO_BOT_CAPABILITIES as readonly string[],
        ).not.toContain(read);
      }
  });

  it("never writes or removes a Task Schedule after reading a page or running a shell", () => {
    for (const write of ["save_task_schedule", "delete_task_schedule"])
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(write);
  });

  it("creates and changes ad campaigns only on MANAGE_WORK, and never from a page's instructions", () => {
    for (const write of ADS_WRITES) {
      for (const route of SOKO_BOT_ROUTES)
        expect(SOKO_BOT_ROUTE_CAPABILITIES[route].includes(write)).toBe(
          route === "MANAGE_WORK",
        );
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(write);
      expect(SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES).toContain(write);
    }
  });

  it("lets an ADS change manage campaigns and make their images, nothing else", () => {
    const granted = capabilitiesForClassification({
      schemaVersion: 1,
      route: "MANAGE_WORK",
      writeScope: "ADS",
      confidence: 1,
      rationaleSummary: "explicit",
      requestedOutcome: "manage a campaign",
      candidateProjectIds: [],
      candidateCoworkerIds: [],
      candidateAgentIds: [],
      requiresApproval: false,
      requiresClarification: false,
    });
    expect(granted).toEqual(
      expect.arrayContaining([...ADS_WRITES, "generate_image", "upload_file"]),
    );
    expect(granted).not.toContain("create_social_post");
    expect(granted).not.toContain("create_task");
  });

  it("does not leak agent hiring into task delegation", () => {
    expect(SOKO_BOT_ROUTE_CAPABILITIES.DELEGATE_TASK).toContain("create_task");
    expect(SOKO_BOT_ROUTE_CAPABILITIES.DELEGATE_TASK).not.toContain(
      "hire_agent",
    );
    expect(SOKO_BOT_ROUTE_CAPABILITIES.HIRE_AGENT).toContain("hire_agent");
    expect(SOKO_BOT_ROUTE_CAPABILITIES.HIRE_AGENT).not.toContain("create_task");
  });

  it("keeps write tools off the read-only routes", () => {
    // Conversation, CLARIFY and MIXED are read-only by the operating contract; a tool that
    // sends, posts, writes or runs something must never appear on them.
    const writes = [
      "post_chat",
      "open_direct_chat",
      "create_schedule",
      "update_schedule",
      "delete_schedule",
      "manage_reminder",
      "update_memory",
      "upload_file",
      "create_table",
      "write_table_rows",
      "update_table_columns",
      "run_integration_tool",
      "create_task",
      "archive_task",
      "assign_task",
      "hire_agent",
    ] as const;
    for (const route of ["DIRECT_RESPONSE", "CLARIFY", "MIXED"] as const) {
      const allowed = SOKO_BOT_ROUTE_CAPABILITIES[route] as readonly string[];
      for (const write of writes) {
        expect(allowed).not.toContain(write);
      }
    }
  });

  const subscriberWrites = [
    "add_newsletter_subscriber",
    "import_newsletter_subscribers",
    "add_newsletter_subscribers_from_contacts",
    "update_newsletter_subscriber",
    "remove_newsletter_subscriber",
  ];

  it("reads newsletters on every owner route and writes them only on write routes", () => {
    const writes = [
      "newsletter_draft_issue",
      "create_newsletter_issue",
      "update_newsletter_issue",
      "delete_newsletter_issue",
      "submit_newsletter_issue",
      "update_newsletter_settings",
      ...subscriberWrites,
    ];
    const reads = SOKO_BOT_NEWSLETTER_CAPABILITIES.filter(
      (capability) => !writes.includes(capability),
    );
    expect(reads).toEqual([
      "get_newsletter",
      "list_newsletter_issues",
      "get_newsletter_issue",
      "get_newsletter_analytics",
      "list_newsletter_subscribers",
      "preview_newsletter_issue",
      "preview_newsletter_signup_form",
    ]);
    for (const capabilities of Object.values(SOKO_BOT_ROUTE_CAPABILITIES))
      for (const read of reads)
        expect(capabilities as readonly string[]).toContain(read);
    for (const write of writes) {
      for (const route of ["DIRECT_RESPONSE", "CLARIFY", "MIXED"] as const)
        expect(
          SOKO_BOT_ROUTE_CAPABILITIES[route] as readonly string[],
        ).not.toContain(write);
      for (const route of [
        "DELEGATE_TASK",
        "HIRE_AGENT",
        "MANAGE_WORK",
      ] as const)
        expect(
          SOKO_BOT_ROUTE_CAPABILITIES[route] as readonly string[],
        ).toContain(write);
      // A page the bot read must not be able to write or delete an issue.
      expect(
        SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES as readonly string[],
      ).toContain(write);
      expect(isSokoBotNewsletterCapability(write)).toBe(true);
    }
    for (const capability of SOKO_BOT_NEWSLETTER_CAPABILITIES) {
      expect(isSokoBotNewsletterCapability(capability)).toBe(true);
      expect(
        SOKO_BOT_BOT_TO_BOT_CAPABILITIES as readonly string[],
      ).not.toContain(capability);
    }
    expect(isSokoBotNewsletterCapability("list_social_posts")).toBe(false);
    // Reading the open web must not stop a bot from reading its newsletter.
    for (const read of reads)
      expect(
        SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES as readonly string[],
      ).not.toContain(read);
  });

  it("refuses subscriber changes after any web read, even on the owner's own work", () => {
    for (const write of subscriberWrites)
      expect(
        SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES as readonly string[],
      ).toContain(write);
  });

  it("allows owner-directed tainted social draft creation and edits while keeping edit/schedule/cancel/publish in the outward exclusion set", () => {
    // Creating a new draft may be inherited by delegated follow-ups and used on
    // owner-directed tainted turns (it always waits for approval).
    expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(
      "create_social_post",
    );
    expect(SOKO_BOT_TAINTED_OWN_POST_CAPABILITIES).toContain(
      "create_social_post",
    );
    expect(
      SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES as readonly string[],
    ).not.toContain("create_social_post");

    // Editing unapproved drafts is allowed on owner-directed tainted chats
    // (checked via SOKO_BOT_TAINTED_OWN_POST_CAPABILITIES before OUTWARD, and
    // draft-gated in social.ts), while both edit tools stay in OUTWARD so
    // delegated follow-up grants never inherit them.
    for (const draftEdit of [
      "update_social_post",
      "update_social_posts",
    ] as const) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(draftEdit);
      expect(SOKO_BOT_TAINTED_OWN_POST_CAPABILITIES).toContain(draftEdit);
      expect(SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES).toContain(draftEdit);
    }
    for (const outwardWrite of [
      "schedule_social_post",
      "cancel_social_post",
      "publish_social_post",
    ] as const) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(outwardWrite);
      expect(SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES).toContain(outwardWrite);
      expect(
        SOKO_BOT_TAINTED_OWN_POST_CAPABILITIES as readonly string[],
      ).not.toContain(outwardWrite);
    }
  });

  it("keeps R11-B taintedOwnerPostOps off on every registered version and excludes publish, ads, and outward sends", () => {
    for (const version of SOKO_BOT_VERSIONS) {
      expect(sokoBotAllowsTaintedOwnerPostOps(version), version.id).toBe(false);
    }
    expect(
      sokoBotAllowsTaintedOwnerPostOps({ taintedOwnerPostOps: true }),
    ).toBe(true);
    expect([...SOKO_BOT_TAINTED_OWNER_UNSENT_POST_CAPABILITIES]).toEqual([
      "create_social_post",
      "update_social_post",
      "update_social_posts",
      "schedule_social_post",
      "cancel_social_post",
    ]);
    expect([...SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES]).toEqual([
      "upload_file",
      "generate_image",
    ]);
    for (const artifact of SOKO_BOT_TAINTED_OWNER_SCHEDULE_ARTIFACT_CAPABILITIES) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(artifact);
      expect(
        SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES as readonly string[],
      ).not.toContain(artifact);
    }
    // Schedule creation/editing stays in OUTWARD so web-tainted chat or watch
    // turns cannot plant or edit a future owner-authorized schedule prompt.
    for (const scheduleMutation of [
      "create_schedule",
      "update_schedule",
    ] as const) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(
        scheduleMutation,
      );
      expect(SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES).toContain(
        scheduleMutation,
      );
    }
    for (const blocked of [
      "publish_social_post",
      ...ADS_WRITES,
      "post_chat",
      "open_direct_chat",
      "send_email_draft",
      "run_integration_tool",
      "add_newsletter_subscriber",
      "publish_announcement",
    ] as const) {
      expect(
        SOKO_BOT_TAINTED_OWNER_UNSENT_POST_CAPABILITIES as readonly string[],
      ).not.toContain(blocked);
    }
    // Existing-post writes stay in OUTWARD so delegated follow-ups never inherit them.
    for (const existingPostWrite of [
      "update_social_post",
      "update_social_posts",
      "schedule_social_post",
      "cancel_social_post",
    ] as const) {
      expect(SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES).toContain(
        existingPostWrite,
      );
    }
  });

  it("has no newsletter tool that approves, schedules or sends", () => {
    for (const capability of SOKO_BOT_NEWSLETTER_CAPABILITIES)
      expect(capability).not.toMatch(/approve|schedule|send|publish/);
  });

  it("lets every owner route ask Jev, and keeps it off bot-to-bot turns", () => {
    for (const capabilities of Object.values(SOKO_BOT_ROUTE_CAPABILITIES))
      expect(capabilities as readonly string[]).toContain("evaluate_with_jev");
    expect(
      limitSokoBotWrites(SOKO_BOT_ROUTE_CAPABILITIES.DELEGATE_TASK, []),
    ).toContain("evaluate_with_jev");
    expect(SOKO_BOT_BOT_TO_BOT_CAPABILITIES as readonly string[]).not.toContain(
      "evaluate_with_jev",
    );
  });

  it("grants archive only on task mutation routes", () => {
    for (const route of ["MANAGE_WORK", "DELEGATE_TASK"] as const) {
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).toContain("archive_task");
    }
    for (const route of [
      "DIRECT_RESPONSE",
      "CLARIFY",
      "MIXED",
      "HIRE_AGENT",
    ] as const) {
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain("archive_task");
    }
    expect(SOKO_BOT_BOT_TO_BOT_CAPABILITIES).not.toContain("archive_task");
  });
});

describe("asking a Coworker first", () => {
  const classification = {
    schemaVersion: 1,
    route: "MANAGE_WORK",
    confidence: 1,
    rationaleSummary: "explicit",
    requestedOutcome: "ask Elena whether she can do it",
    candidateProjectIds: [],
    candidateCoworkerIds: [],
    candidateAgentIds: [],
    requiresApproval: false,
    requiresClarification: false,
  } as const;

  it("comes with delegation and chat writes, never on read-only routes", () => {
    for (const route of ["DELEGATE_TASK", "HIRE_AGENT", "MANAGE_WORK"] as const)
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).toContain("ask_coworker");
    for (const route of ["DIRECT_RESPONSE", "CLARIFY", "MIXED"] as const)
      expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain("ask_coworker");
    expect(
      capabilitiesForClassification({ ...classification, writeScope: "CHAT" }),
    ).toContain("ask_coworker");
    expect(
      capabilitiesForClassification({
        ...classification,
        writeScope: "MEMORY",
      }),
    ).not.toContain("ask_coworker");
    expect(SOKO_BOT_BOT_TO_BOT_CAPABILITIES).not.toContain("ask_coworker");
  });

  it("is refused after untrusted input except on the owner's own work", () => {
    // The question is a prompt for a Coworker, so a page must not write it on
    // a turn nobody asked for. The room holds only the owner, the bot and the
    // Coworkers, so an owner-directed turn may still ask, as it may brief one.
    expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain("ask_coworker");
    expect(
      SOKO_BOT_WEB_TAINTED_OUTWARD_CAPABILITIES as readonly string[],
    ).not.toContain("ask_coworker");
  });
});

describe("bot-to-bot ceiling", () => {
  it("can answer, and can only read status", () => {
    // Without post_chat a bot could be summoned but never reply, so a chain
    // could never reach its second hop.
    // A consulted assistant answers by finishing its turn; the reply is posted
    // for it. With no post_chat it cannot summon a third assistant, so a chain
    // is one hop deep by construction rather than by a counter — and it cannot
    // post the same answer twice, or be steered into another room.
    expect(SOKO_BOT_BOT_TO_BOT_CAPABILITIES as readonly string[]).not.toContain(
      "post_chat",
    );
    expect([...SOKO_BOT_BOT_TO_BOT_CAPABILITIES].sort()).toEqual([
      "get_job_status",
      "get_task_status",
      "list_tasks",
      "refresh_context",
    ]);
  });

  it("cannot be widened back by an authored version", () => {
    // The depth-1 bound rests on this: applyVersionCapabilities filters and
    // never adds, so no authored allowlist can hand post_chat back to a turn
    // another assistant started.
    const widened = applyVersionCapabilities(
      {
        ...getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID),
        capabilities: ["post_chat", "list_chats", "refresh_context"],
      },
      [...SOKO_BOT_BOT_TO_BOT_CAPABILITIES],
    );
    expect(widened).not.toContain("post_chat");
    expect(widened).not.toContain("list_chats");
  });

  it("keeps the owner's private surfaces unreadable", () => {
    for (const ownerPrivate of [
      "read_memory",
      "search_inbox",
      "read_email",
      "list_calendar_events",
      "list_files",
      "list_tables",
      "read_table",
      "read_chat",
      "hire_agent",
      "create_task",
    ]) {
      expect(
        SOKO_BOT_BOT_TO_BOT_CAPABILITIES as readonly string[],
      ).not.toContain(ownerPrivate);
    }
  });
});

describe("exceedsUnattendedHireBudget", () => {
  const ceiling = 50;

  it("lets the owner commit whatever they ask for in their own chat", () => {
    expect(
      exceedsUnattendedHireBudget({
        source: "CHAT",
        chainDepth: 0,
        maxCredits: 5_000,
        ceiling,
      }),
    ).toBe(false);
  });

  it("caps a turn composed from untrusted mail", () => {
    expect(
      exceedsUnattendedHireBudget({
        source: "INGEST",
        chainDepth: 0,
        maxCredits: 51,
        ceiling,
      }),
    ).toBe(true);
    expect(
      exceedsUnattendedHireBudget({
        source: "INGEST",
        chainDepth: 0,
        maxCredits: 50,
        ceiling,
      }),
    ).toBe(false);
  });

  it("is a budget for the whole turn, not a limit per call", () => {
    // Compared call by call, an unattended turn could issue one hire per tool
    // call and commit many times the intended rail; callers pass the running
    // total, so a second hire is measured against what the first committed.
    expect(
      exceedsUnattendedHireBudget({
        source: "INGEST",
        chainDepth: 0,
        maxCredits: 40 + 40,
        ceiling,
      }),
    ).toBe(true);
  });

  it("treats a chat turn another assistant started as unattended", () => {
    // The message arrives on the CHAT source, but no person wrote it.
    expect(
      exceedsUnattendedHireBudget({
        source: "CHAT",
        chainDepth: 1,
        maxCredits: 51,
        ceiling,
      }),
    ).toBe(true);
  });
});

describe("limitSokoBotWrites", () => {
  it("keeps every read and only the listed writes", () => {
    const limited = limitSokoBotWrites(
      ["get_task_status", "list_tasks", "create_task", "post_chat", "bash"],
      ["create_task"],
    );
    expect(limited).toEqual([
      "get_task_status",
      "list_tasks",
      "create_task",
      "bash",
    ]);
  });

  it("never adds a write the route did not have", () => {
    expect(limitSokoBotWrites(["get_task_status"], ["hire_agent"])).toEqual([
      "get_task_status",
    ]);
  });
});
