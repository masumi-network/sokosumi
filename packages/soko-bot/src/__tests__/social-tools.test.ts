import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  applyVersionCapabilities,
  capabilitiesForClassification,
  composeSystemPrompt,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  isSokoBotDecisionTarget,
  SOKO_BOT_BOT_TO_BOT_CAPABILITIES,
  SOKO_BOT_ROUTE_CAPABILITIES,
  SOKO_BOT_ROUTES,
  SOKO_BOT_TOOL_DESCRIPTIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
  SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES,
  type TurnClassification,
} from "../index.js";

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const postId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const socialConnectionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const scheduledAt = "2026-10-01T12:00:00+02:00";
const media = {
  pathname: "drive/users/owner/launch.png",
  fileUrl: "https://store.public.blob.vercel-storage.com/launch.png",
  name: "launch.png",
  size: 240000,
  mimeType: "image/png",
  kind: "image",
};
const reads = [
  "list_project_social_accounts",
  "get_posting_instructions",
  "list_social_posts",
  "list_social_post_statistics",
  "refresh_social_post_statistics",
  "list_social_account_statistics",
  "refresh_social_account_statistics",
  "get_social_post",
] as const;
const writes = [
  "create_social_post",
  "update_social_post",
  "schedule_social_post",
  "cancel_social_post",
  "publish_social_post",
] as const;
const schemas = SOKO_BOT_TOOL_INPUT_SCHEMAS;
const inputs = {
  list_project_social_accounts: { projectId },
  get_posting_instructions: { projectId },
  list_social_posts: { projectId },
  list_social_post_statistics: { projectId },
  refresh_social_post_statistics: { projectId, postId },
  list_social_account_statistics: { projectId },
  refresh_social_account_statistics: {
    projectId,
    connectionId: socialConnectionId,
  },
  get_social_post: { projectId, postId },
  create_social_post: { projectId, text: "Launch" },
  update_social_post: { projectId, postId, revision: 0, text: "Launch" },
  schedule_social_post: { projectId, postId, revision: 0, scheduledAt },
  cancel_social_post: { projectId, postId, revision: 0 },
  publish_social_post: { projectId, postId, revision: 0 },
};

function classification(
  writeScope?: TurnClassification["writeScope"],
): TurnClassification {
  return {
    route: "MANAGE_WORK",
    writeScope,
    schemaVersion: 1,
    confidence: 1,
    rationaleSummary: "Owner request",
    requestedOutcome: "Manage project posts",
    candidateProjectIds: [projectId],
    candidateCoworkerIds: [],
    candidateAgentIds: [],
    requiresClarification: false,
    requiresApproval: false,
  };
}

describe("Social tool contracts", () => {
  it.each([...reads, ...writes])(
    "%s accepts its intended input but rejects scope and actor overrides",
    (capability) => {
      const schema = schemas[capability];
      const input = inputs[capability];
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse({ ...input, projectId: "invalid" }).success).toBe(
        false,
      );
      for (const field of [
        "workspaceId",
        "organizationId",
        "actor",
        "userId",
        "coworkerId",
        "sokoBotId",
        "provider",
      ]) {
        expect(
          schema.safeParse({ ...input, [field]: "override" }).success,
        ).toBe(false);
      }
      const json = z.toJSONSchema(schema);
      expect(json.type).toBe("object");
      expect(json.additionalProperties).toBe(false);
    },
  );

  it("bounds pagination and accepts all eight states", () => {
    expect(schemas.list_social_posts.parse({ projectId })).toEqual({
      projectId,
      limit: 20,
    });
    expect(
      schemas.list_social_posts.safeParse({
        projectId,
        cursor: postId,
        limit: 100,
        statuses: [
          "DRAFT",
          "NEEDS_APPROVAL",
          "SCHEDULED",
          "PUBLISHING",
          "PUBLISHED",
          "FAILED",
          "MISSED",
          "CANCELED",
        ],
      }).success,
    ).toBe(true);
    for (const patch of [
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { cursor: "invalid" },
      { statuses: [] },
      { statuses: ["UNKNOWN"] },
      { statuses: "DRAFT,SCHEDULED" },
    ]) {
      expect(
        schemas.list_social_posts.safeParse({ projectId, ...patch }).success,
      ).toBe(false);
    }
  });

  it("validates statistics provider and publication filters", () => {
    const schema = schemas.list_social_post_statistics;
    expect(
      schema.parse({ projectId, provider: "x", publishedFrom: scheduledAt }),
    ).toEqual({
      projectId,
      provider: "x",
      publishedFrom: scheduledAt,
      limit: 20,
    });
    for (const patch of [
      { provider: "unknown" },
      { limit: 101 },
      { cursor: "invalid" },
      { publishedFrom: "not-a-date" },
      {
        publishedFrom: "2026-10-02T12:00:00Z",
        publishedUntil: "2026-10-01T12:00:00Z",
      },
    ]) {
      expect(schema.safeParse({ projectId, ...patch }).success).toBe(false);
    }
  });

  it("keeps v22 performance instructions available while preserving released prompts", () => {
    const version = getSokoBotVersion("v22");
    expect(version.skills).toContain("social-performance");
    expect(version.skills).not.toContain("chat-result-previews");
    expect(version.systemPrompt).toBe(getSokoBotVersion("v19").systemPrompt);
    expect(version.model).toBe(getSokoBotVersion("v19").model);
    expect(composeSystemPrompt(version)).toContain(
      "refresh_social_post_statistics",
    );
    expect(composeSystemPrompt(version)).toContain("lifetime totals");
    for (const id of ["v19", "v20", "v21"]) {
      expect(getSokoBotVersion(id).skills).not.toContain("social-performance");
      expect(composeSystemPrompt(getSokoBotVersion(id))).not.toContain(
        "# Social performance",
      );
    }
    expect(DEFAULT_SOKO_BOT_VERSION_ID).toBe("v42");
  });

  it("tells the bot to read posting instructions before drafting", () => {
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.create_social_post).toMatch(
      /^Before drafting, call get_posting_instructions/,
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.get_posting_instructions).toContain(
      "separate from project memory and DESIGN.md",
    );
  });

  it("describes available publishing platforms while retaining all-provider history", () => {
    const descriptions = SOKO_BOT_TOOL_DESCRIPTIONS;
    for (const key of [
      "list_project_social_accounts",
      "create_social_post",
      "update_social_post",
      "schedule_social_post",
      "publish_social_post",
    ] as const) {
      expect(descriptions[key]).toContain(
        "Public publishing platforms: X, YouTube, LinkedIn, Instagram, Facebook.",
      );
      expect(descriptions[key]).toContain("Coming soon");
      expect(descriptions[key]).toContain("enabledProviders");
      expect(descriptions[key]).not.toContain("beta workspace");
    }
    expect(descriptions.list_project_social_accounts).toMatch(/Instagram/);
    expect(descriptions.create_social_post).toMatch(/video/);
    expect(descriptions.create_social_post).toMatch(/LinkedIn/);
    expect(descriptions.create_social_post).toMatch(/Needs approval/);
    expect(descriptions.create_social_post).toContain(
      "The post lands as Needs approval (NEEDS_APPROVAL)",
    );
    expect(descriptions.publish_social_post).toMatch(/Needs approval/);
  });

  it("leaves approval to people and prepares the chat card after creation", () => {
    const descriptions = SOKO_BOT_TOOL_DESCRIPTIONS;
    expect(descriptions.create_social_post).toContain(
      "Tell the owner it is waiting for approval",
    );
    expect(descriptions.create_social_post).toContain(
      'preview_result with reference {kind:"social_post",id,projectId}',
    );
    expect(descriptions.create_social_post).toContain("Approve and Reject");
    for (const capability of [
      "create_social_post",
      "schedule_social_post",
      "publish_social_post",
    ] as const) {
      expect(descriptions[capability]).toContain(
        "You never approve or reject posts",
      );
    }
    expect(descriptions.publish_social_post).toContain(
      "Never call it while status is Needs approval (NEEDS_APPROVAL)",
    );
    expect(descriptions.create_social_post).toContain(
      "never call publish_social_post while approval is pending",
    );
  });

  it("requires text or media for creation and preserves partial updates", () => {
    expect(
      schemas.create_social_post.parse({ projectId, text: "  Launch  " }).text,
    ).toBe("Launch");
    expect(
      schemas.create_social_post.safeParse({ projectId, text: " " }).success,
    ).toBe(false);
    expect(
      schemas.create_social_post.safeParse({
        projectId,
        text: "x".repeat(3000),
      }).success,
    ).toBe(true);
    expect(
      schemas.create_social_post.safeParse({
        projectId,
        text: "x".repeat(63207),
      }).success,
    ).toBe(false);
    expect(
      schemas.create_social_post.safeParse({
        projectId,
        text: "",
        media: [media],
      }).success,
    ).toBe(true);
    expect(
      schemas.create_social_post.safeParse({
        projectId,
        text: "",
        media: Array.from({ length: 21 }, () => media),
      }).success,
    ).toBe(false);
    expect(
      schemas.update_social_post.safeParse({
        projectId,
        postId,
        revision: 0,
        text: "",
        socialConnectionId: null,
      }).success,
    ).toBe(true);
  });

  it.each(["create_social_post", "update_social_post"] as const)(
    "%s accepts 20 media items for X posts",
    (capability) => {
      const input = {
        ...inputs[capability],
        socialConnectionId,
        media: Array.from({ length: 20 }, () => media),
      };
      expect(schemas[capability].safeParse(input).success).toBe(true);
      expect(
        schemas[capability].safeParse({
          ...input,
          media: Array.from({ length: 21 }, () => media),
        }).success,
      ).toBe(false);
    },
  );

  it("accepts 20 media items when creating a scheduled X post", () => {
    expect(
      schemas.create_social_post.safeParse({
        ...inputs.create_social_post,
        socialConnectionId,
        media: Array.from({ length: 20 }, () => media),
        scheduledAt,
      }).success,
    ).toBe(true);
  });

  it.each(["create_social_post", "update_social_post"] as const)(
    "%s accepts X thread parts, a quote, and a first comment like Core's REST API",
    (capability) => {
      const input = {
        ...inputs[capability],
        text: "x".repeat(300),
        firstComment: "#launch",
        threadParts: [
          { text: "Second" },
          { text: "", media: [{ fileId: socialConnectionId }] },
        ],
        quotedPostId: postId,
      };
      expect(schemas[capability].parse(input)).toMatchObject({
        threadParts: [
          { text: "Second" },
          { text: "", media: [{ fileId: socialConnectionId }] },
        ],
        quotedPostId: postId,
        firstComment: "#launch",
      });
      expect(
        schemas[capability].safeParse({ ...input, quotedPostId: null }).success,
      ).toBe(true);
      expect(
        schemas[capability].safeParse({ ...input, threadParts: [] }).success,
      ).toBe(true);
      for (const patch of [
        { quotedPostId: "invalid" },
        { threadParts: [{ text: "Second", position: 2 }] },
        { threadParts: Array.from({ length: 25 }, () => ({ text: "Part" })) },
        { threadParts: [{ text: "x".repeat(63207) }] },
        { firstComment: "x".repeat(25_001) },
        { thread: [{ text: "Second" }] },
      ]) {
        expect(
          schemas[capability].safeParse({ ...input, ...patch }).success,
        ).toBe(false);
      }
      expect(
        schemas[capability].safeParse({
          ...input,
          threadParts: Array.from({ length: 24 }, () => ({ text: "Part" })),
        }).success,
      ).toBe(true);
    },
  );

  it("lists quote candidates with Core's filters", () => {
    expect(
      schemas.list_social_posts.parse({
        projectId,
        quoteCandidates: true,
        excludePostId: postId,
        search: " launch ",
      }),
    ).toEqual({
      projectId,
      quoteCandidates: true,
      excludePostId: postId,
      search: "launch",
      limit: 20,
    });
    for (const patch of [
      { quoteCandidates: "true" },
      { excludePostId: "invalid" },
      { search: "x".repeat(501) },
    ]) {
      expect(
        schemas.list_social_posts.safeParse({ projectId, ...patch }).success,
      ).toBe(false);
    }
  });

  it("tells the bot each account's real text limit, threads, and quotes", () => {
    const descriptions = SOKO_BOT_TOOL_DESCRIPTIONS;
    for (const key of [
      "list_project_social_accounts",
      "create_social_post",
      "update_social_post",
    ] as const) {
      expect(descriptions[key]).toContain("textLimit");
      expect(descriptions[key]).toContain("xPremium");
      expect(descriptions[key]).toContain("25,000");
      expect(descriptions[key]).toContain("280");
    }
    for (const key of ["create_social_post", "update_social_post"] as const) {
      expect(descriptions[key]).toContain("threadParts");
      expect(descriptions[key]).toContain("up to 24 more posts");
      expect(descriptions[key]).toMatch(/one long post/);
      expect(descriptions[key]).toMatch(/offer a thread/);
      expect(descriptions[key]).toContain("quotedPostId");
      expect(descriptions[key]).toContain("quoteCandidates: true");
      expect(descriptions[key]).toMatch(/strictly after/);
      expect(descriptions[key]).toContain("firstCommentLimit");
    }
    expect(descriptions.update_social_post).toMatch(/\[\] removes them/);
    expect(descriptions.list_social_posts).toContain("quoteCandidates: true");
    expect(descriptions.schedule_social_post).toMatch(/strictly after/);
    expect(descriptions.publish_social_post).toMatch(/quote/);
  });

  it.each(["create_social_post", "schedule_social_post"] as const)(
    "%s accepts explicit offsets and validates timezones and accounts",
    (capability) => {
      const input = {
        ...inputs[capability],
        scheduledAt,
        timezone: "Europe/Prague",
        socialConnectionId,
      };
      expect(schemas[capability].safeParse(input).success).toBe(true);
      for (const patch of [
        { scheduledAt: "tomorrow" },
        { scheduledAt: "2026-10-01T12:00:00" },
        { timezone: "Invalid/Timezone" },
        { socialConnectionId: "invalid" },
      ]) {
        expect(
          schemas[capability].safeParse({ ...input, ...patch }).success,
        ).toBe(false);
      }
    },
  );

  it.each(writes.filter((capability) => capability !== "create_social_post"))(
    "%s requires an observed revision and valid post id",
    (capability) => {
      const { revision: _revision, ...input } = inputs[capability];
      expect(schemas[capability].safeParse(input).success).toBe(false);
      for (const revision of [-1, 0.5, "0"]) {
        expect(
          schemas[capability].safeParse({ ...input, revision }).success,
        ).toBe(false);
      }
      expect(
        schemas[capability].safeParse({
          ...input,
          revision: 0,
          postId: "invalid",
        }).success,
      ).toBe(false);
    },
  );
});

describe("Social capability ceilings", () => {
  it("grants reads on every owner route and writes only on SOCIAL or WORK", () => {
    for (const route of SOKO_BOT_ROUTES) {
      for (const read of reads) {
        expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).toContain(read);
      }
      if (route !== "MANAGE_WORK") {
        for (const write of writes) {
          expect(SOKO_BOT_ROUTE_CAPABILITIES[route]).not.toContain(write);
        }
      }
    }
    for (const scope of ["SOCIAL", "WORK"] as const) {
      const granted = capabilitiesForClassification(classification(scope));
      for (const write of writes) expect(granted).toContain(write);
    }
    for (const scope of [
      undefined,
      "MEMORY",
      "SCHEDULE",
      "CHAT",
      "FILE",
      "INTEGRATION",
    ] as const) {
      const granted = capabilitiesForClassification(classification(scope));
      for (const write of writes) expect(granted).not.toContain(write);
    }
    const social = capabilitiesForClassification(classification("SOCIAL"));
    for (const unrelated of [
      "create_task",
      "hire_agent",
      "run_integration_tool",
      "create_schedule",
      "request_user_decision",
    ]) {
      expect(social).not.toContain(unrelated);
    }
  });

  it("keeps every social capability off the bot-to-bot ceiling", () => {
    for (const capability of [...reads, ...writes]) {
      expect(SOKO_BOT_BOT_TO_BOT_CAPABILITIES).not.toContain(capability);
    }
  });

  it("blocks every social mutation after untrusted web or shell input", () => {
    for (const write of writes) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).toContain(write);
      expect(isSokoBotDecisionTarget(write)).toBe(false);
    }
    for (const read of reads) {
      expect(SOKO_BOT_WEB_TAINTED_BLOCKED_CAPABILITIES).not.toContain(read);
    }
  });

  it("accepts scheduledAt and timezone on update_social_post and update_social_posts for draft time moves", () => {
    expect(
      schemas.update_social_post.parse({
        projectId,
        postId,
        revision: 0,
        scheduledAt,
        timezone: "Europe/Berlin",
      }),
    ).toEqual({
      projectId,
      postId,
      revision: 0,
      scheduledAt,
      timezone: "Europe/Berlin",
    });
    expect(
      schemas.update_social_posts.parse({
        projectId,
        posts: [{ postId, revision: 1, scheduledAt, timezone: "UTC" }],
      }),
    ).toEqual({
      projectId,
      posts: [{ postId, revision: 1, scheduledAt, timezone: "UTC" }],
    });
    for (const invalid of [
      { scheduledAt: "2026-10-01T12:00:00" },
      { scheduledAt: "not-a-date" },
      { scheduledAt: null },
      { timezone: "Mars/Olympus" },
    ]) {
      expect(
        schemas.update_social_post.safeParse({
          projectId,
          postId,
          revision: 0,
          ...invalid,
        }).success,
      ).toBe(false);
    }
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_social_post).toContain(
      "DRAFT or NEEDS_APPROVAL",
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_social_post).toContain(
      'Reserve "unscheduled" strictly for posts with scheduledAt: null',
    );
    expect(SOKO_BOT_TOOL_DESCRIPTIONS.update_social_post).toContain(
      "schedule_social_post",
    );
  });

  it("exposes social tools through the current version without widening ceilings", () => {
    const version = getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID);
    const social = capabilitiesForClassification(classification("SOCIAL"));
    expect(applyVersionCapabilities(version, social)).toEqual([
      ...social.filter(
        (capability) =>
          capability !== "post_chat" &&
          capability !== "open_direct_chat" &&
          capability !== "ask_coworker",
      ),
      "read_skill",
    ]);
    expect(
      applyVersionCapabilities(
        { ...version, capabilities: [...reads, ...writes] },
        SOKO_BOT_BOT_TO_BOT_CAPABILITIES,
      ),
    ).toEqual(["read_skill"]);
  });
});

describe("read_context", () => {
  it("is offered only to a version that reads context on demand", () => {
    const all = capabilitiesForClassification(classification("SOCIAL"));
    expect(all).toContain("read_context");
    expect(
      applyVersionCapabilities(getSokoBotVersion("v36"), all),
    ).not.toContain("read_context");
    expect(applyVersionCapabilities(getSokoBotVersion("v38"), all)).toContain(
      "read_context",
    );
    expect(
      applyVersionCapabilities(getSokoBotVersion("cmo-v23"), all),
    ).not.toContain("read_context");
  });
});
