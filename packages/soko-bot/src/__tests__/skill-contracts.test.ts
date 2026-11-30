import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ACTION_LABELS } from "../action-labels.js";
import {
  ACTION_RESULT_CARD_KINDS,
  ACTION_RESULT_REMOVAL_KINDS,
  CHAT_RESULT_REFERENCE_KINDS,
  chatResultReferenceSchema,
} from "../result-previews.js";
import {
  SOKO_BOT_TOOL_DESCRIPTIONS,
  SOKO_BOT_TOOL_INPUT_SCHEMAS,
} from "../tool-contracts.js";
import {
  CMO_SOKO_BOT_VERSION_ID,
  DEFAULT_SOKO_BOT_VERSION_ID,
  getSokoBotVersion,
  SOKO_BOT_PRODUCT_VERSIONS,
  SOKO_BOT_VERSIONS,
} from "../versions/index.js";
import {
  allContractSources,
  checkActionCardMapping,
  checkCardAndFieldReferences,
  checkUniversalRuleContracts,
  checkUnknownToolNames,
  checkVersionToolReferences,
  evaluateContractFindings,
  KNOWN_LIVE_CONTRACT_DRIFT,
} from "../versions/skill-contracts.js";

const ALL_VERSIONS = [...SOKO_BOT_VERSIONS, ...SOKO_BOT_PRODUCT_VERSIONS];

describe("skill and tool contract self-consistency (B4 / R5-B)", () => {
  it("locks CHAT_RESULT_REFERENCE_KINDS to chatResultReferenceSchema", () => {
    const schemaKinds = chatResultReferenceSchema.options
      .map((option) => option.shape.kind.value)
      .sort();
    expect([...CHAT_RESULT_REFERENCE_KINDS].sort()).toEqual(schemaKinds);
  });

  it("has zero unexpected drift across checks 1-4 and zero stale allowlist entries", () => {
    const sources = allContractSources(ALL_VERSIONS);
    const findings = [
      ...checkUnknownToolNames(sources),
      ...checkVersionToolReferences(ALL_VERSIONS),
      ...checkCardAndFieldReferences(sources),
      ...checkActionCardMapping(ACTION_LABELS, ACTION_RESULT_CARD_KINDS),
      ...checkUniversalRuleContracts(ALL_VERSIONS),
    ];

    const { unexpected, staleAllowlist } = evaluateContractFindings(
      findings,
      KNOWN_LIVE_CONTRACT_DRIFT,
    );

    expect(
      unexpected.map((f) => `${f.key}: ${f.message}`),
      "Unexpected skill/schema contract drift found",
    ).toEqual([]);
    expect(
      staleAllowlist,
      "Remove fixed entries from KNOWN_LIVE_CONTRACT_DRIFT",
    ).toEqual([]);
  });

  it("Check 1a catches unknown backticked, curl, and scripted tool names", () => {
    const findings = checkUnknownToolNames([
      {
        label: "skill:fake",
        content: [
          "Call `create_nonexistent_thing` first.",
          'curl "$SOKO_TOOLS_URL/delete_imaginary_item"',
          'await call("fetch_missing_tool", {})',
        ].join("\n"),
      },
    ]);
    expect(findings.map((f) => f.key)).toEqual([
      "check1a:skill:fake:create_nonexistent_thing",
      "check1a:skill:fake:delete_imaginary_item",
      "check1a:skill:fake:fetch_missing_tool",
    ]);
  });

  it("Check 1b catches a registered tool named in a live version that is not offered to it", () => {
    const live = getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID);
    const broken = {
      ...live,
      systemPrompt: `${live.systemPrompt}\nUse \`open_direct_chat\` to message teammates.`,
    };
    const findings = checkVersionToolReferences([broken]);
    expect(findings.map((f) => f.key)).toContain(
      `check1b:${live.id}:systemPrompt:open_direct_chat`,
    );
  });

  it("Check 2a catches unknown card kinds and missing/extra card fields", () => {
    const findings = checkCardAndFieldReferences([
      {
        label: "skill:cards-drift",
        content: [
          'Newsletter card: `{kind:"newsletter_issue",id}`.',
          'Social post missing projectId: `{kind:"social_post",id}`.',
          'Task with invented field: `{kind:"task",id,status}`.',
          'Bad JSON example: preview_result({"reference":{"kind":"task","id":"t1","href":"/tasks/t1"}})',
        ].join("\n"),
      },
    ]);
    expect(findings.map((f) => f.key)).toEqual([
      "check2a:skill:cards-drift:unknown-kind:newsletter_issue",
      "check2a:skill:cards-drift:kind-fields:social_post:projectId:",
      "check2a:skill:cards-drift:kind-fields:task::status",
      "check2a:skill:cards-drift:kind-fields:task::href",
      'check2a:skill:cards-drift:preview-json-invalid:{"reference":{"kind":"task","id":"t1","href":"/tasks/t1"}}',
    ]);
  });

  it("Check 2b catches unknown tool input fields and invalid enum literals in examples", () => {
    const findings = checkCardAndFieldReferences([
      {
        label: "skill:fields-drift",
        content: [
          'create_task({"name":"x","bogusField":true})',
          'curl -s "$SOKO_TOOLS_URL/search_inbox" -d \'{"input":{"provider":"gmail","wrongParam":1}}\'',
          "Call `wait_for` (`kind: imaginary_kind`) or `create_task` with `nonexistentArg`.",
        ].join("\n"),
      },
    ]);
    expect(findings.map((f) => f.key)).toEqual([
      "check2b:skill:fields-drift:call:create_task:bogusField",
      "check2b:skill:fields-drift:curl:search_inbox:wrongParam",
      "check2b:skill:fields-drift:enum:wait_for:kind:imaginary_kind",
      "check2b:skill:fields-drift:with:create_task:nonexistentArg",
    ]);
  });

  it("Check 3 catches unmapped writes, invalid kinds, and invalid removal entries", () => {
    // Task-link and reminder receipts target TaskLink/Nudge rows, not Task/Schedule cards.
    expect(ACTION_RESULT_CARD_KINDS.link_tasks).toBeNull();
    expect(ACTION_RESULT_CARD_KINDS.manage_reminder).toBeNull();
    expect(ACTION_RESULT_REMOVAL_KINDS).toEqual({
      archive_task: "task",
      delete_schedule: "bot_schedule",
      delete_task_schedule: "task_schedule",
      delete_file: "file",
    });

    const findings = checkActionCardMapping(
      {
        create_task: "Created task",
        create_newsletter_issue: "Created newsletter draft",
        archive_task: "Archived task",
      },
      {
        create_newsletter_issue: "not_a_card" as never,
        archive_task: "task",
      },
      {
        archive_task: "task",
      },
    );
    expect(findings.map((f) => f.key)).toEqual([
      "check3:missing-card-mapping:create_task",
      "check3:invalid-card-kind:create_newsletter_issue:not_a_card",
      "check3:removal-must-be-no-card:archive_task",
    ]);
  });

  it("accepts a real wait_for example with a chat reply and rejects an invalid wait_for kind", () => {
    const valid = {
      kind: "chat_reply",
      id: "room-one",
      then: "send the updated estimate",
    };
    expect(SOKO_BOT_TOOL_INPUT_SCHEMAS.wait_for.safeParse(valid).success).toBe(
      true,
    );
    expect(
      checkCardAndFieldReferences([
        {
          label: "skill:waiting",
          content: `wait_for(${JSON.stringify(valid)})`,
        },
      ]),
    ).toEqual([]);

    const invalid = { kind: "not_a_wake_kind", id: "room-one", then: "reply" };
    expect(
      checkCardAndFieldReferences([
        {
          label: "skill:waiting",
          content: `wait_for(${JSON.stringify(invalid)})`,
        },
      ]).map((f) => f.key),
    ).toEqual([
      "check2b:skill:waiting:call-enum:wait_for:kind:not_a_wake_kind",
    ]);
  });

  it("catches an unknown tool referenced only in a rendered description", () => {
    const version = getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID);
    const old = SOKO_BOT_TOOL_DESCRIPTIONS.search_inbox;
    const unknownTool = "get_missing_inbox_thread";
    try {
      Object.assign(SOKO_BOT_TOOL_DESCRIPTIONS, {
        search_inbox: `Next call \`${unknownTool}\`.`,
      });
      const findings = [
        ...checkUnknownToolNames(allContractSources([version])),
        ...checkVersionToolReferences([version]),
      ];
      expect(findings.some((f) => f.key.includes(unknownTool))).toBe(true);
    } finally {
      Object.assign(SOKO_BOT_TOOL_DESCRIPTIONS, { search_inbox: old });
    }
  });

  it("Check 4 catches universal-rule regressions", () => {
    const liveDefault = getSokoBotVersion(DEFAULT_SOKO_BOT_VERSION_ID);
    const liveCmo = getSokoBotVersion(CMO_SOKO_BOT_VERSION_ID);
    const findings = checkUniversalRuleContracts([liveDefault, liveCmo], {
      skills: [
        {
          id: "result-cards-send-message",
          content: "Call `preview_result` for every created item.",
        },
        {
          id: "cmo-launch-video",
          content: "Show its preview card after creating the post.",
        },
      ],
      toolDescriptions: {
        ...SOKO_BOT_TOOL_DESCRIPTIONS,
        preview_result: "Prepare a card after every create.",
        generate_image: "Generate an image.",
      },
      generateImageSchema: z.object({ prompt: z.string() }),
    });
    expect(findings.map((f) => f.key)).toEqual([
      "check4:result-cards-no-card-boundary:skill:result-cards-send-message",
      "check4:result-cards-no-card-boundary:desc:preview_result",
      "check4:cuso-no-preview-card:skill:cmo-launch-video",
      "check4:generate-image-constraints-exposed:schema:generate_image",
    ]);
  });
});
