import { CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  isSokoBotDecisionTarget,
  SOKO_BOT_CAPABILITIES,
  SOKO_BOT_NEWSLETTER_SUBSCRIBER_BATCH_MAX,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  sokoBotArchiveTaskInputSchema,
  sokoBotCreateTaskInputSchema,
  sokoBotLinkTasksInputSchema,
  sokoBotListTasksInputSchema,
  sokoBotPostChatInputSchema,
  sokoBotReplyToTaskInputSchema,
  sokoBotSetTaskParentInputSchema,
  sokoBotUpdateAssignedTaskInputSchema,
  sokoBotUpdateTaskInputSchema,
} from "../index.js";

describe("Soko Bot tool contracts", () => {
  it("lets post_chat send as much as a person may post", () => {
    const post = (length: number) =>
      sokoBotPostChatInputSchema.safeParse({
        roomId: "room-1",
        content: "x".repeat(length),
      }).success;
    // A day's complete PR roundup ran past the old 4,000 characters.
    expect(post(9_000)).toBe(true);
    expect(post(CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH)).toBe(true);
    expect(post(CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH + 1)).toBe(false);
  });

  it("defines one input schema and description for every capability", () => {
    expect(Object.keys(SOKO_BOT_TOOL_INPUT_SCHEMAS).sort()).toEqual(
      [...SOKO_BOT_CAPABILITIES].sort(),
    );
    expect(Object.keys(SOKO_BOT_TOOL_DESCRIPTIONS).sort()).toEqual(
      [...SOKO_BOT_CAPABILITIES].sort(),
    );
  });

  it("cannot set or filter by the event-only CREATED status", () => {
    expect(
      sokoBotCreateTaskInputSchema.safeParse({ name: "x", status: "CREATED" })
        .success,
    ).toBe(false);
    expect(
      sokoBotUpdateTaskInputSchema.safeParse({
        taskId: "t",
        status: "CREATED",
      }).success,
    ).toBe(false);
    expect(
      sokoBotReplyToTaskInputSchema.safeParse({
        taskId: "t",
        comment: "c",
        status: "CREATED",
      }).success,
    ).toBe(false);
    expect(
      sokoBotUpdateAssignedTaskInputSchema.safeParse({
        taskId: "t",
        comment: "c",
        status: "CREATED",
      }).success,
    ).toBe(false);
    expect(
      sokoBotListTasksInputSchema.safeParse({ status: "CREATED" }).success,
    ).toBe(false);
  });

  it("normalizes task input at shared Eve/Core boundary", () => {
    expect(
      sokoBotCreateTaskInputSchema.parse({ name: "  Launch campaign  " }),
    ).toMatchObject({ name: "Launch campaign", status: "DRAFT" });
  });

  it("requires an exact prior-read revision for archival and keeps one archive tool", () => {
    const archive = {
      taskId: "task-one",
      expectedUpdatedAt: "2026-09-26T12:00:00.000Z",
    };
    expect(sokoBotArchiveTaskInputSchema.parse(archive)).toEqual(archive);
    expect(
      sokoBotArchiveTaskInputSchema.safeParse({ taskId: "task-one" }).success,
    ).toBe(false);
    expect(
      sokoBotArchiveTaskInputSchema.safeParse({
        ...archive,
        expectedUpdatedAt: "yesterday",
      }).success,
    ).toBe(false);
    expect(
      sokoBotArchiveTaskInputSchema.safeParse({ ...archive, taskId: "" })
        .success,
    ).toBe(false);
    expect(
      sokoBotArchiveTaskInputSchema.safeParse({
        ...archive,
        status: "CANCELED",
      }).success,
    ).toBe(false);
    expect(
      sokoBotUpdateTaskInputSchema.safeParse({ ...archive, archive: true })
        .success,
    ).toBe(false);
    expect(isSokoBotDecisionTarget("archive_task")).toBe(true);
  });

  it("links no parent or child: a parent is a sub-task now", () => {
    for (const relation of ["parent", "child"])
      expect(
        sokoBotLinkTasksInputSchema.safeParse({
          taskId: "a",
          peerTaskId: "b",
          relation,
        }).success,
      ).toBe(false);
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.link_tasks).toContain("set_task_parent");
  });

  it("tells the bot get_task_status lists a capped number of sub-tasks", () => {
    // Core returns at most 25 sub-tasks and a subtaskCount of all of them.
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.get_task_status).toMatch(
      /first 25.*subtaskCount/,
    );
  });

  it("sets or clears a parent, and never leaves it out", () => {
    // Core's move reads an absent parentTaskId as "keep the parent", so a
    // call without one would answer success and change nothing.
    const taskId = "01960001-0001-7001-8001-000000000001";
    const parentTaskId = "01960001-0001-7001-8001-000000000002";
    expect(
      sokoBotSetTaskParentInputSchema.safeParse({ taskId, parentTaskId })
        .success,
    ).toBe(true);
    expect(
      sokoBotSetTaskParentInputSchema.safeParse({ taskId, parentTaskId: null })
        .success,
    ).toBe(true);
    expect(sokoBotSetTaskParentInputSchema.safeParse({ taskId }).success).toBe(
      false,
    );
  });

  it("restricts decision requests to supported mutation targets", () => {
    expect(isSokoBotDecisionTarget("hire_agent")).toBe(true);
    expect(isSokoBotDecisionTarget("clarify_scope")).toBe(false);
  });

  it("converts write_table_rows to an object schema without an intersection root", () => {
    const jsonSchema = z.toJSONSchema(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.write_table_rows,
    );

    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.allOf).toBeUndefined();
    expect(jsonSchema.properties).toHaveProperty("tableId");
    expect(jsonSchema.required).toContain("tableId");
  });

  it("keeps write_table_rows validation and the 100-row bound", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.write_table_rows;
    const tableId = "00000000-0000-4000-8000-000000000001";
    const row = (value: string) => ({
      values: {
        "00000000-0000-4000-8000-000000000002": value,
      },
    });

    expect(
      schema.safeParse({
        key: "batch",
        tableId,
        insert: Array.from({ length: 100 }, (_, index) => row(String(index))),
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({
        key: "batch",
        tableId,
        insert: Array.from({ length: 101 }, (_, index) => row(String(index))),
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ key: "batch", tableId, insert: [], patch: [] })
        .success,
    ).toBe(false);
  });
});

describe("newsletter read tools", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const reads = [
    "get_newsletter",
    "list_newsletter_issues",
    "get_newsletter_issue",
    "get_newsletter_analytics",
    "list_newsletter_subscribers",
  ] as const;
  const issueId = "44444444-4444-4444-8444-444444444444";
  const valid = (capability: (typeof reads)[number]) =>
    capability === "get_newsletter_issue"
      ? { projectId, issueId }
      : { projectId };

  it.each(reads)(
    "%s needs a project and takes no approval or send flag",
    (capability) => {
      const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS[capability];
      expect(schema.safeParse(valid(capability)).success).toBe(true);
      expect(schema.safeParse({}).success).toBe(false);
      for (const field of ["approve", "autoApprove", "schedule", "send"])
        expect(
          schema.safeParse({ ...valid(capability), [field]: true }).success,
        ).toBe(false);
    },
  );

  it.each(reads)("%s tells the model content is untrusted", (capability) => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS[capability]).toMatch(/untrusted/i);
  });

  it("pages lists by default and bounds the page size", () => {
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.list_newsletter_issues.parse({ projectId }),
    ).toEqual({ projectId, limit: 20 });
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.list_newsletter_subscribers.safeParse({
        projectId,
        limit: 101,
      }).success,
    ).toBe(false);
    expect(
      SOKO_BOT_TOOL_INPUT_SCHEMAS.get_newsletter_analytics.safeParse({
        projectId,
        from: "2026-02-30",
      }).success,
    ).toBe(false);
  });
});

describe("newsletter issue write tools", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const issueId = "44444444-4444-4444-8444-444444444444";
  const content = [
    { type: "heading", level: 2, text: "News" },
    { type: "image", url: "https://example.com/a.png", alt: "A" },
    { type: "divider" },
  ];
  const create = SOKO_BOT_TOOL_INPUT_SCHEMAS.create_newsletter_issue;
  const update = SOKO_BOT_TOOL_INPUT_SCHEMAS.update_newsletter_issue;
  const remove = SOKO_BOT_TOOL_INPUT_SCHEMAS.delete_newsletter_issue;
  const created = { projectId, subject: "Hi", template: "IMAGES", content };

  it("creates from exact blocks and never from raw HTML or http links", () => {
    expect(create.safeParse(created).success).toBe(true);
    expect(create.safeParse({ ...created, content: [] }).success).toBe(false);
    expect(
      create.safeParse({
        ...created,
        content: [{ type: "html", html: "<b>hi</b>" }],
      }).success,
    ).toBe(false);
    expect(
      create.safeParse({
        ...created,
        content: [{ type: "button", label: "Go", url: "http://example.com" }],
      }).success,
    ).toBe(false);
  });

  it("edits need the read revision, a change, and content with a new template", () => {
    const ref = { projectId, issueId, revision: 2 };
    expect(update.safeParse({ ...ref, subject: "New" }).success).toBe(true);
    expect(update.safeParse({ ...ref, previewText: null }).success).toBe(true);
    expect(update.safeParse(ref).success).toBe(false);
    expect(
      update.safeParse({ projectId, issueId, subject: "New" }).success,
    ).toBe(false);
    expect(update.safeParse({ ...ref, template: "TEXT" }).success).toBe(false);
    expect(
      update.safeParse({ ...ref, template: "TEXT", content }).success,
    ).toBe(true);
    expect(remove.safeParse(ref).success).toBe(true);
    expect(remove.safeParse({ projectId, issueId }).success).toBe(false);
    expect(update.safeParse({ ...ref, content: [] }).success).toBe(true);
  });

  it("accepts every Studio block and Files images on create and update", () => {
    const fileId = "55555555-5555-4555-8555-555555555555";
    const blocks = [
      ...content,
      { type: "image", fileId, alt: "Launch", width: 40, align: "right" },
      {
        type: "columns",
        columns: [{ text: "A", fileId, alt: "A" }, { text: "B" }],
      },
      { type: "spacer", size: "lg" },
      {
        type: "social",
        links: [{ network: "website", url: "https://example.com" }],
      },
      { type: "footer", text: "Thanks for reading" },
    ];
    expect(create.parse({ ...created, content: blocks }).content).toEqual(
      blocks,
    );
    expect(
      update.parse({ projectId, issueId, revision: 1, content: blocks })
        .content,
    ).toEqual(blocks);
  });

  it.each([
    { type: "image", alt: "A" },
    { type: "image", fileId: "not-an-id", alt: "A" },
    {
      type: "image",
      fileId: issueId,
      url: "https://example.com/a.png",
      alt: "A",
    },
    { type: "image", url: "https://example.com/a.png", alt: "A", width: 9 },
    { type: "image", url: "https://example.com/a.png", alt: "A", width: 101 },
    { type: "image", url: "https://example.com/a.png", alt: "A", align: "top" },
    {
      type: "columns",
      columns: [
        { text: "A", fileId: issueId, imageUrl: "https://example.com/a.png" },
        { text: "B" },
      ],
    },
    { type: "columns", columns: [{ text: "A" }] },
    { type: "spacer", size: "xl" },
    {
      type: "social",
      links: [{ network: "website", url: "http://example.com" }],
    },
  ])("rejects an invalid Studio block: %j", (block) => {
    expect(create.safeParse({ ...created, content: [block] }).success).toBe(
      false,
    );
  });

  it.each([
    "create_newsletter_issue",
    "update_newsletter_issue",
    "delete_newsletter_issue",
  ] as const)("%s leaves approving and sending to a person", (capability) => {
    const description = SOKO_BOT_TOOL_DESCRIPTIONS[capability];
    expect(description).toMatch(/untrusted/i);
    expect(description).toMatch(
      /never approves, schedules or sends|Newsletter UI/i,
    );
  });

  it("says an edit sends the issue back for approval and deletes need the owner", () => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_newsletter_issue).toMatch(
      /returns the issue to DRAFT.*approve it again/,
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.delete_newsletter_issue).toMatch(
      /owner explicitly asks/,
    );
  });
});

describe("newsletter preview and submit tools", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const issueId = "44444444-4444-4444-8444-444444444444";
  const preview = SOKO_BOT_TOOL_INPUT_SCHEMAS.preview_newsletter_issue;
  const submit = SOKO_BOT_TOOL_INPUT_SCHEMAS.submit_newsletter_issue;
  const unsaved = {
    projectId,
    subject: "Hi",
    template: "TEXT",
    content: [{ type: "text", text: "News" }],
  };

  it("previews a saved issue or unsaved content, never both", () => {
    expect(preview.safeParse({ projectId, issueId }).success).toBe(true);
    expect(preview.safeParse(unsaved).success).toBe(true);
    expect(preview.safeParse({ projectId }).success).toBe(false);
    expect(preview.safeParse({ ...unsaved, issueId }).success).toBe(false);
    expect(
      preview.safeParse({ projectId, subject: "Hi", template: "TEXT" }).success,
    ).toBe(false);
    expect(
      preview.safeParse({
        ...unsaved,
        content: [{ type: "html", html: "<b>hi</b>" }],
      }).success,
    ).toBe(false);
  });

  it("previews an unsaved design on a saved or unsaved issue", () => {
    const brand = {
      spacing: "roomy",
      buttonShape: "pill",
      signupForm: { accentColor: "#abc" },
    };
    expect(
      preview.parse({ projectId, issueId, brand, includeHtml: true }),
    ).toMatchObject({ brand, includeHtml: true });
    expect(preview.parse({ ...unsaved, brand }).brand).toEqual(brand);
    expect(preview.safeParse({ ...unsaved, content: [] }).success).toBe(true);
    expect(
      preview.safeParse({
        projectId,
        issueId,
        brand: { buttonShape: "circle" },
      }).success,
    ).toBe(false);
  });

  it("offers a read-only signup form preview with no delivery flags", () => {
    const signup = SOKO_BOT_TOOL_INPUT_SCHEMAS.preview_newsletter_signup_form;
    expect(signup.parse({ projectId })).toEqual({ projectId });
    for (const field of ["sendNow", "approve", "scheduledAt", "brand"])
      expect(signup.safeParse({ projectId, [field]: true }).success).toBe(
        false,
      );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.preview_newsletter_signup_form).toMatch(
      /effective design.*overrides/,
    );
  });

  it("submits with the read revision and takes no approval or send flag", () => {
    const ref = { projectId, issueId, revision: 0 };
    expect(submit.safeParse(ref).success).toBe(true);
    expect(submit.safeParse({ projectId, issueId }).success).toBe(false);
    for (const field of [
      "approve",
      "autoApprove",
      "skipApproval",
      "scheduledAt",
      "sendNow",
    ]) {
      expect(submit.safeParse({ ...ref, [field]: true }).success).toBe(false);
      expect(
        preview.safeParse({ projectId, issueId, [field]: true }).success,
      ).toBe(false);
    }
  });

  it("says preview sends nothing and submit only asks a person to approve", () => {
    const previewText = SOKO_BOT_TOOL_DESCRIPTIONS.preview_newsletter_issue;
    expect(previewText).toMatch(/never saves, submits or sends/);
    expect(previewText).toMatch(/untrusted/i);
    const submitText = SOKO_BOT_TOOL_DESCRIPTIONS.submit_newsletter_issue;
    expect(submitText).toMatch(/only asks a human to approve/);
    expect(submitText).toMatch(/NEVER approves, schedules or sends/);
    expect(submitText).toMatch(/Newsletter UI/);
    expect(submitText).toMatch(/untrusted/i);
  });
});

describe("newsletter settings tool", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const settings = SOKO_BOT_TOOL_INPUT_SCHEMAS.update_newsletter_settings;

  it("changes only what it is given, and at least one thing", () => {
    expect(
      settings.safeParse({ projectId, brand: { primaryColor: "#1a2b3c" } })
        .success,
    ).toBe(true);
    expect(
      settings.safeParse({ projectId, brand: { logoUrl: null } }).success,
    ).toBe(true);
    expect(settings.safeParse({ projectId, name: "Weekly" }).success).toBe(
      true,
    );
    expect(settings.safeParse({ projectId }).success).toBe(false);
    expect(settings.safeParse({ projectId, brand: {} }).success).toBe(false);
  });

  it("patches Studio design and signup overrides, including inheritance resets", () => {
    const brand = {
      headerImageUrl: "https://example.com/header.png",
      primaryColor: "#123456",
      accentColor: "#abc",
      backgroundColor: "#ffffff",
      buttonTextColor: "#000",
      fontFamily: "Arial",
      footerText: "Thanks",
      buttonShape: "pill",
      headerAlign: "center",
      spacing: "roomy",
      signupForm: {
        accentColor: "#def",
        buttonTextColor: null,
        buttonShape: "square",
        headerAlign: "left",
        spacing: "compact",
      },
    };
    expect(settings.parse({ projectId, brand }).brand).toEqual(brand);
    expect(
      settings.parse({ projectId, brand: { signupForm: null } }).brand,
    ).toEqual({ signupForm: null });
  });

  it.each([
    { brand: { primaryColor: "blue" } },
    { brand: { accentColor: "#12345" } },
    { brand: { logoUrl: "http://example.com/logo.png" } },
    { brand: { logoUrl: "javascript:alert(1)" } },
    { brand: { css: "body{}" } },
    { brand: { signupForm: {} } },
    { brand: { signupForm: { accentColor: "blue" } } },
    { brand: { signupForm: { spacing: "wide" } } },
    { brand: { signupForm: { buttonShape: "circle" } } },
    { brand: { signupForm: { logoUrl: "https://example.com/logo.png" } } },
    { replyTo: "not-an-email" },
    { name: "" },
  ])("rejects %j", (change) => {
    expect(settings.safeParse({ projectId, ...change }).success).toBe(false);
  });

  it("takes no approval or send flag", () => {
    for (const field of ["approve", "autoApprove", "skipApproval", "sendNow"])
      expect(
        settings.safeParse({ projectId, name: "Weekly", [field]: true })
          .success,
      ).toBe(false);
  });

  it("says sender, reply-to and welcome email need the owner's word", () => {
    const description = SOKO_BOT_TOOL_DESCRIPTIONS.update_newsletter_settings;
    expect(description).toMatch(/owner explicitly asks/);
    expect(description).toMatch(/senderName, replyTo and the welcome email/);
    expect(description).toMatch(/untrusted/i);
    expect(description).toMatch(/never approves, schedules or sends/);
  });
});

describe("newsletter subscriber tools", () => {
  const projectId = "11111111-1111-4111-8111-111111111111";
  const subscriberId = "44444444-4444-4444-8444-444444444444";
  const contactId = "55555555-5555-4555-8555-555555555555";
  const add = SOKO_BOT_TOOL_INPUT_SCHEMAS.add_newsletter_subscriber;
  const csv = SOKO_BOT_TOOL_INPUT_SCHEMAS.import_newsletter_subscribers;
  const contacts =
    SOKO_BOT_TOOL_INPUT_SCHEMAS.add_newsletter_subscribers_from_contacts;
  const update = SOKO_BOT_TOOL_INPUT_SCHEMAS.update_newsletter_subscriber;
  const remove = SOKO_BOT_TOOL_INPUT_SCHEMAS.remove_newsletter_subscriber;
  const writes = [
    "add_newsletter_subscriber",
    "import_newsletter_subscribers",
    "add_newsletter_subscribers_from_contacts",
    "update_newsletter_subscriber",
    "remove_newsletter_subscriber",
  ] as const;

  it("needs a consent choice for every addition", () => {
    const person = { projectId, email: "ada@example.com" };
    expect(add.safeParse(person).success).toBe(false);
    expect(add.safeParse({ ...person, consent: "ASK" }).success).toBe(true);
    expect(add.safeParse({ ...person, consent: "CONFIRMED" }).success).toBe(
      true,
    );
    expect(add.safeParse({ ...person, consent: "YES" }).success).toBe(false);
    expect(csv.safeParse({ projectId, fileId: "file-1" }).success).toBe(false);
    expect(
      csv.safeParse({ projectId, fileId: "file-1", consent: "ASK" }).success,
    ).toBe(true);
    expect(
      contacts.safeParse({ projectId, contactIds: [contactId] }).success,
    ).toBe(false);
  });

  it("adds from contacts or lists, at most the batch cap of ids", () => {
    expect(SOKO_BOT_NEWSLETTER_SUBSCRIBER_BATCH_MAX).toBe(100);
    expect(
      contacts.safeParse({
        projectId,
        contactListIds: [contactId],
        consent: "ASK",
      }).success,
    ).toBe(true);
    expect(contacts.safeParse({ projectId, consent: "ASK" }).success).toBe(
      false,
    );
    expect(
      contacts.safeParse({
        projectId,
        contactIds: Array.from({ length: 101 }, () => contactId),
        consent: "ASK",
      }).success,
    ).toBe(false);
  });

  it("renames or changes status as the Subscribers page allows", () => {
    const ref = { projectId, subscriberId };
    expect(update.safeParse({ ...ref, name: "Ada" }).success).toBe(true);
    expect(update.safeParse({ ...ref, status: "UNSUBSCRIBED" }).success).toBe(
      true,
    );
    expect(update.safeParse({ ...ref, status: "BOUNCED" }).success).toBe(false);
    expect(update.safeParse(ref).success).toBe(false);
    expect(remove.safeParse(ref).success).toBe(true);
  });

  it.each(writes)("%s takes no approval, send or skip flag", (capability) => {
    const valid = {
      add_newsletter_subscriber: {
        projectId,
        email: "ada@example.com",
        consent: "ASK",
      },
      import_newsletter_subscribers: {
        projectId,
        fileId: "file-1",
        consent: "ASK",
      },
      add_newsletter_subscribers_from_contacts: {
        projectId,
        contactIds: [contactId],
        consent: "ASK",
      },
      update_newsletter_subscriber: { projectId, subscriberId, name: "Ada" },
      remove_newsletter_subscriber: { projectId, subscriberId },
    }[capability];
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS[capability];
    expect(schema.safeParse(valid).success).toBe(true);
    for (const field of [
      "approve",
      "autoApprove",
      "skipApproval",
      "skipConfirmation",
      "sendNow",
    ])
      expect(schema.safeParse({ ...valid, [field]: true }).success).toBe(false);
  });

  it.each(writes)(
    "%s says it needs the owner and treats data as untrusted",
    (capability) => {
      const description = SOKO_BOT_TOOL_DESCRIPTIONS[capability];
      expect(description).toMatch(/owner (explicitly )?asks in their chat/);
      expect(description).toMatch(/untrusted/i);
    },
  );

  it("says only the owner can vouch for consent, and where bigger batches go", () => {
    for (const capability of [
      "add_newsletter_subscriber",
      "import_newsletter_subscribers",
      "add_newsletter_subscribers_from_contacts",
    ] as const) {
      const description = SOKO_BOT_TOOL_DESCRIPTIONS[capability];
      expect(description).toMatch(/ASK emails/);
      expect(description).toMatch(/own chat message this turn/);
      expect(description).toMatch(/never approves, schedules or sends/i);
    }
    for (const capability of [
      "import_newsletter_subscribers",
      "add_newsletter_subscribers_from_contacts",
    ] as const)
      expect(SOKO_BOT_TOOL_DESCRIPTIONS[capability]).toMatch(
        /At most 100 people per call.*Subscribers page/,
      );
  });
});

describe("evaluate_with_jev input", () => {
  const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.evaluate_with_jev;
  const triage = {
    key: "mail0",
    question: "How urgent is mail0 for the owner?",
    options: [
      { name: "URGENT", criteria: "Needs the owner today." },
      { name: "BULK", criteria: "Nothing to do." },
    ],
  };
  const yesNo = { key: "asksForMoney", question: "Does mail0 ask for money?" };

  it("takes a short state and 1–10 yes/no or choice questions", () => {
    expect(
      schema.safeParse({
        state: '{"mail0":{"subject":"Payout failed"}}',
        questions: [triage, yesNo],
      }).success,
    ).toBe(true);
    expect(schema.safeParse({ state: "x", questions: [] }).success).toBe(false);
    expect(
      schema.safeParse({
        state: "x",
        questions: Array.from({ length: 11 }, (_, index) => ({
          ...yesNo,
          key: `q${index}`,
        })),
      }).success,
    ).toBe(false);
  });

  it("bounds the state and refuses ambiguous keys and options", () => {
    const invalid = (input: unknown) => !schema.safeParse(input).success;
    expect(invalid({ state: "x".repeat(12_001), questions: [yesNo] })).toBe(
      true,
    );
    expect(invalid({ state: "x", questions: [yesNo, yesNo] })).toBe(true);
    expect(
      invalid({ state: "x", questions: [{ ...yesNo, key: "1 bad" }] }),
    ).toBe(true);
    expect(
      invalid({
        state: "x",
        questions: [{ ...triage, options: [triage.options[0]] }],
      }),
    ).toBe(true);
    expect(
      invalid({
        state: "x",
        questions: [
          { ...triage, options: [triage.options[0], triage.options[0]] },
        ],
      }),
    ).toBe(true);
  });

  it("converts to a plain object schema for the model", () => {
    const jsonSchema = z.toJSONSchema(schema);
    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.required).toEqual(["state", "questions"]);
  });
});

describe("Ads read tool contracts", () => {
  const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const accountId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const inputs = {
    list_ad_accounts: { projectId },
    list_ad_campaigns: { projectId, accountId },
    find_ad_targeting: { projectId, accountId },
    get_market_keywords: { projectId },
    get_ad_campaign: { projectId, accountId, campaignId: "23850000000000000" },
  } as const;

  it.each(Object.keys(inputs) as (keyof typeof inputs)[])(
    "%s takes strict ids and says the bot never connects ad accounts itself",
    (capability) => {
      const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS[capability];
      expect(schema.safeParse(inputs[capability]).success).toBe(true);
      expect(
        schema.safeParse({ ...inputs[capability], projectId: "nope" }).success,
      ).toBe(false);
      expect(
        schema.safeParse({ ...inputs[capability], workspaceId: "x" }).success,
      ).toBe(false);
      expect(SOKO_BOT_TOOL_DESCRIPTIONS[capability]).toMatch(/never connect/i);
    },
  );

  it("defaults the campaign range and rejects unknown ranges", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.list_ad_campaigns;
    expect(schema.parse(inputs.list_ad_campaigns).range).toBe("LAST_30_DAYS");
    expect(
      schema.safeParse({ ...inputs.list_ad_campaigns, range: "LAST_YEAR" })
        .success,
    ).toBe(false);
  });

  it("points campaign creation at the Market keywords", () => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_ad_campaign).toContain(
      "get_market_keywords",
    );
  });

  it("searches locations only for a non-empty query", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.find_ad_targeting;
    expect(
      schema.safeParse({ ...inputs.find_ad_targeting, locationQuery: "Berlin" })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ ...inputs.find_ad_targeting, locationQuery: "" })
        .success,
    ).toBe(false);
  });
});

describe("create_ad_campaign contract", () => {
  const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.create_ad_campaign;
  const base = {
    projectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    name: "Spring",
    dailyBudget: 25,
  };
  const common = {
    locationIds: ["1003854"],
    languageIds: ["1001"],
    finalUrl: "https://example.com",
  };
  const search = {
    type: "SEARCH",
    ...common,
    keywords: [{ text: "running shoes", matchType: "EXACT" }],
    headlines: ["One", "Two", "Three"],
    descriptions: ["First line.", "Second line."],
  };
  const display = {
    type: "DISPLAY",
    ...common,
    businessName: "Sokosumi",
    headlines: ["One"],
    longHeadline: "A longer headline",
    descriptions: ["First line."],
    images: [
      { fileId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", role: "LANDSCAPE" },
      { fileId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", role: "SQUARE" },
    ],
  };

  it.each([search, display])("takes a valid $type campaign", (google) => {
    expect(schema.safeParse({ ...base, google }).success).toBe(true);
  });

  it("refuses unknown keys, bad ids and a Display image that is not a file id", () => {
    for (const bad of [
      { ...base, google: search, workspaceId: "x" },
      { ...base, google: { ...search, status: "ENABLED" } },
      { ...base, google: { ...search, locationIds: ["Berlin"] } },
      { ...base, google: { ...search, headlines: ["One", "Two"] } },
      { ...base, google: { ...display, images: [{ role: "SQUARE" }] } },
      {
        ...base,
        google: { ...display, images: [{ fileId: "x", role: "SQUARE" }] },
      },
      { ...base, dailyBudget: 0, google: search },
    ])
      expect(schema.safeParse(bad).success).toBe(false);
  });

  it("says the campaign is paused and the bot never connects accounts", () => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_ad_campaign).toMatch(/paused/i);
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_ad_campaign).toMatch(
      /never connect/i,
    );
  });
});

describe("ad campaign management contracts", () => {
  const base = {
    projectId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    accountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    campaignId: "23850000000000000",
  };

  it("defaults the details range and takes a digit campaign id only", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.get_ad_campaign;
    expect(schema.parse(base).range).toBe("LAST_30_DAYS");
    expect(schema.safeParse({ ...base, range: "LAST_YEAR" }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...base, campaignId: "brand" }).success).toBe(
      false,
    );
  });

  describe("update_ad_campaign", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.update_ad_campaign;

    // Google writes a budget and a status separately, so one change per call
    // keeps a refused call honestly unsent.
    it("takes a status or a budget, one per call, and nothing else", () => {
      for (const change of [
        { status: "PAUSED" },
        { status: "ACTIVE" },
        { dailyBudget: 12.5 },
      ])
        expect(schema.safeParse({ ...base, ...change }).success).toBe(true);
      for (const bad of [
        base,
        { ...base, status: "PAUSED", dailyBudget: 12.5 },
        { ...base, status: "REMOVED" },
        { ...base, dailyBudget: 0 },
        { ...base, status: "PAUSED", workspaceId: "x" },
      ])
        expect(schema.safeParse(bad).success).toBe(false);
    });

    it("lets the bot resume only when the owner asks", () => {
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_ad_campaign).toMatch(
        /only resume when the owner asks/i,
      );
    });
  });

  describe("delete_ad_campaign", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.delete_ad_campaign;

    it("takes the project, account and a digit campaign id, and nothing else", () => {
      expect(schema.safeParse(base).success).toBe(true);
      for (const bad of [
        { ...base, campaignId: "brand" },
        { projectId: base.projectId, accountId: base.accountId },
        { ...base, status: "REMOVED" },
        { ...base, workspaceId: "x" },
      ])
        expect(schema.safeParse(bad).success).toBe(false);
    });

    it("tells the bot it cannot be undone and to prefer pausing", () => {
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.delete_ad_campaign).toMatch(
        /cannot be undone/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.delete_ad_campaign).toContain(
        "update_ad_campaign",
      );
    });
  });

  describe("edit_ad_campaign", () => {
    const schema = SOKO_BOT_TOOL_INPUT_SCHEMAS.edit_ad_campaign;
    const common = {
      locationIds: ["1003854"],
      languageIds: ["1001"],
      finalUrl: "https://example.com",
    };
    const display = {
      type: "DISPLAY",
      ...common,
      businessName: "Sokosumi",
      headlines: ["One"],
      longHeadline: "A longer headline",
      descriptions: ["First line."],
      images: [
        { assetId: "123456", role: "LANDSCAPE" },
        { fileId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", role: "SQUARE" },
      ],
    };
    const edit = { ...base, name: "Spring", dailyBudget: 25 };

    it("keeps images by assetId and adds new ones by fileId", () => {
      expect(schema.safeParse({ ...edit, google: display }).success).toBe(true);
    });

    it("refuses an image with both or neither id, and a Search spec with unknown keys", () => {
      for (const image of [
        { assetId: "123456", fileId: display.images[1].fileId, role: "SQUARE" },
        { assetId: "not-digits", role: "SQUARE" },
        { role: "SQUARE" },
      ])
        expect(
          schema.safeParse({
            ...edit,
            google: { ...display, images: [image] },
          }).success,
        ).toBe(false);
      expect(
        schema.safeParse({
          ...edit,
          google: {
            type: "SEARCH",
            ...common,
            keywords: [{ text: "shoes", matchType: "EXACT" }],
            headlines: ["One", "Two", "Three"],
            descriptions: ["First line.", "Second line."],
            status: "ENABLED",
          },
        }).success,
      ).toBe(false);
    });

    it("tells the bot to read the campaign first and leave the status alone", () => {
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.edit_ad_campaign).toContain(
        "get_ad_campaign",
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.edit_ad_campaign).toContain(
        "update_ad_campaign",
      );
    });
  });

  it("guides clean prompt removal on update_schedule and clear draft approval status on social/newsletter drafts", () => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_schedule).toMatch(
      /delete that instruction cleanly.*rather than leaving negative reminders/i,
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_social_post).toMatch(
      /Needs approval \(NEEDS_APPROVAL\).*unpublished draft awaiting approval.*review and approve/i,
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.newsletter_draft_issue).toMatch(
      /unsent DRAFT.*not sent yet.*Newsletter UI/i,
    );
  });

  describe("mechanical trap guardrails in tool contracts", () => {
    it("steers visual requests to generate_image raster output and documents model credit tiers", () => {
      const imageDesc = SOKO_BOT_TOOL_DESCRIPTIONS.generate_image;
      expect(imageDesc).toMatch(/raster image \(JPEG\/PNG\)/i);
      expect(imageDesc).toMatch(/never hand-author \.svg files/i);
      expect(imageDesc).toContain("image/svg+xml");
      expect(imageDesc).toContain("muse-image, ~1 credit");
      expect(imageDesc).toContain("ideogram-v3 (~3 credits)");
      expect(imageDesc).toContain("gemini-pro (~15 credits)");

      const uploadDesc = SOKO_BOT_TOOL_DESCRIPTIONS.upload_file;
      expect(uploadDesc).toContain("generate_image");
      expect(uploadDesc).toMatch(/never hand-author \.svg files/i);
      expect(uploadDesc).not.toContain("write it as SVG markup");
      expect(uploadDesc).toContain("create_table");
      expect(uploadDesc).toContain("write_table_rows");

      const scheduleDesc = SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule;
      expect(scheduleDesc).toContain("generate_image");
      expect(scheduleDesc).not.toContain("make any graphic as SVG");

      const schemaJson = JSON.stringify(
        z.toJSONSchema(SOKO_BOT_TOOL_INPUT_SCHEMAS.generate_image, {
          unrepresentable: "any",
        }),
      );
      expect(schemaJson).toContain("muse-image");
      expect(schemaJson).toContain("~1 credit");
      expect(schemaJson).toContain("ideogram-v3");
      expect(schemaJson).toContain("gemini-pro");
    });

    it("steers tables to create_table/write_table_rows and keeps send_message off the owner", () => {
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_table).toMatch(
        /never paste a raw markdown table in chat/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_table).toContain(
        "write_table_rows",
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.send_message).toMatch(
        /never for your owner/i,
      );
    });

    it("documents synchronous image readiness, waiting: false continuation, non-owner schedule read-only capabilities, and complete schedule audits", () => {
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.wait_for).toMatch(
        /End your turn only when wait_for returns waiting: true/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.wait_for).toMatch(
        /waiting: false.*do not end your turn/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.generate_image).toMatch(
        /already returns status SUCCEEDED.*call get_image in this same turn/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.generate_image).toMatch(
        /omit projectId only when the workspace has a single open Project/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule).toMatch(
        /non-owner wakes.*pass explicit read-only `capabilities`/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_schedule).toMatch(
        /create the schedule only; do not also kick off an immediate one-off `create_task`/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.list_schedules).toMatch(
        /list all returned schedules with who created each \(createdBy\)/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.save_task_schedule).toMatch(
        /Standalone recurring work done solely by a Coworker belongs here/i,
      );
      expect(SOKO_BOT_TOOL_DESCRIPTIONS.save_task_schedule).toMatch(
        /one create_schedule whose run calls create_task with followUp/i,
      );
    });
  });
});
