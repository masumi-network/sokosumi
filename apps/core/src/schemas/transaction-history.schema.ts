import { z } from "@hono/zod-openapi";

import { dateTimeSchema } from "@/helpers/datetime";
import { NETWORKS } from "@/lib/network";
import { taskPaymentClaimDisputeStatusSchema } from "@/schemas/coworker-grant.schema";

/**
 * Transactions is the credit ledger, not an activity feed. One row is
 * one `Transaction` — credits taken by a job, an image, a task event, a
 * coworker seat or Soko Bot, or credits added by a top up — labelled by
 * whichever entity links to it. Rows carry the ledger row's own `createdAt`
 * and are therefore immune to the row-touch writes that corrupted the old
 * `history.sortAt` projection.
 */
export const transactionHistoryKinds = [
  "job",
  "image",
  "task",
  "coworker",
  "sokoBot",
  "seoChat",
  "contacts",
  "topUp",
  "unattributed",
] as const;

const transactionHistoryOwnerObjectSchema = z
  .object({
    userId: z.string().openapi({
      description: "User the credits were taken from",
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    name: z.string().openapi({
      description: "Display name of the user",
      example: "Alice Johnson",
    }),
    image: z.string().nullable().openapi({
      description: "Profile image URL. Null when no image is set.",
      example: "https://example.com/avatar.jpg",
    }),
  })
  .openapi("TransactionHistoryOwner");

const transactionHistoryCoworkerObjectSchema = z
  .object({
    coworkerId: z.string().openapi({
      description:
        "Coworker that initiated or is attributed to this ledger row",
      example: "cow_123",
    }),
    name: z.string().openapi({
      description: "Display name of the Coworker",
      example: "Growth Partner",
    }),
    image: z.string().nullable().openapi({
      description: "Avatar URL of the Coworker",
      example: null,
    }),
  })
  .openapi("TransactionHistoryCoworker");

const transactionHistoryBaseItemSchema = z.object({
  id: z.string().openapi({
    description:
      "Transaction ID. This is the ledger row's own ID and the pagination cursor.",
    example: "01960001-0001-7001-8001-000000000001",
  }),
  title: z.string().openapi({
    description: "Display label for what the credits were spent on",
    example: "Research competitors",
  }),
  description: z.string().nullable().openapi({
    description: "Secondary detail about the consumption, when one is known",
    example: "Research Agent",
  }),
  credits: z.number().openapi({
    description:
      "Credits this row moved, always positive. `kind: topUp` added them; every other kind took them. The magnitude of the signed ledger amount.",
    example: 5,
  }),
  consumedAt: dateTimeSchema.openapi({
    description:
      "When the credits moved (`Transaction.createdAt`). The list sorts by this field.",
  }),
  projectId: z.string().uuid().nullable().openapi({
    description:
      "Project the consumption belongs to. Null for sources that are not project-scoped.",
    example: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  }),
  // Union-with-null instead of `.nullable()` on the named schema: `.nullable()`
  // leaks `| null` into the generated component and makes the client
  // transformer call the owner converter unconditionally. Mirrors
  // `jobSchema.share` / `taskSchema.share`.
  owner: z.union([transactionHistoryOwnerObjectSchema, z.null()]).openapi({
    description:
      "User the credits were taken from. Null for organization-level consumptions with no user, or when the user was deleted.",
    example: null,
  }),
  coworker: z
    .union([transactionHistoryCoworkerObjectSchema, z.null()])
    .optional()
    .openapi({
      description:
        "Coworker attributed to this transaction (Task events, Jobs, usage charges, and refunds).",
      example: null,
    }),
  disputeStatus: z
    .union([taskPaymentClaimDisputeStatusSchema, z.null()])
    .optional()
    .openapi({
      description:
        "Masumi 7-day escrow dispute status when this row corresponds to a Masumi TaskPaymentClaim.",
      example: null,
    }),
  disputeUnlockTime: z.union([dateTimeSchema, z.null()]).optional().openapi({
    description:
      "Masumi escrow unlockTime deadline when this row corresponds to a Masumi TaskPaymentClaim.",
    example: null,
  }),
});

const ledgerFields = {
  network: z.enum(NETWORKS),
  affectsBalance: z.boolean().openapi({
    description:
      "true when this entry moved credits on a balance (a debit or a credit); false for a Preprod entry, which is recorded and not charged",
  }),
};

const transactionHistoryJobItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("job"),
    jobId: z.string().openapi({
      description: "Job that consumed the credits",
      example: "job_123",
    }),
    agentId: z.string().nullable().openapi({
      description: "Agent that ran the job, for deep-linking",
      example: "agent_123",
    }),
    agentName: z.string().nullable().openapi({
      description: "Resolved display name of the agent",
      example: "Research Agent",
    }),
    agentIcon: z.string().nullable().openapi({
      description: "Resolved icon URL for the agent",
      example: "https://example.com/research.svg",
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryJobItem");

const transactionHistoryImageItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("image"),
    imageJobId: z.string().uuid().openapi({
      description: "Image studio generation that consumed the credits",
      example: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    }),
    modelLabel: z.string().openapi({
      description:
        "Display name of the model, resolved from the studio catalog. Falls back to the provider endpoint for a model the catalog no longer lists.",
      example: "Gemini 3.1 Flash Image",
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryImageItem");

const transactionHistoryTaskItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("task"),
    taskId: z.string().openapi({
      description: "Task whose event consumed the credits",
      example: "tsk_123",
    }),
    taskEventId: z.string().openapi({
      description: "Task event that carries the charge",
      example: "evt_123",
    }),
    taskArchived: z.boolean().openapi({
      description:
        "Whether the task is archived. An archived task cannot be opened, so clients should not link to it.",
      example: false,
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryTaskItem");

const transactionHistoryCoworkerItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("coworker"),
    coworkerId: z.string().openapi({
      description: "Coworker whose usage consumed the credits",
      example: "cow_123",
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryCoworkerItem");

export const transactionHistorySokoBotItemSchema =
  transactionHistoryBaseItemSchema
    .extend({
      kind: z.literal("sokoBot"),
      sokoBotId: z.string().uuid().openapi({
        description: "Soko Bot whose usage consumed the credits",
        example: "01960001-0001-7001-8001-000000000099",
      }),
    })
    .extend(ledgerFields)
    .openapi("TransactionHistorySokoBotItem");

const transactionHistorySeoChatItemSchema = transactionHistoryBaseItemSchema
  .extend({ kind: z.literal("seoChat") })
  .extend(ledgerFields)
  .openapi("TransactionHistorySeoChatItem");

const transactionHistoryContactsItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("contacts"),
    contactListId: z.string().uuid().nullable().openapi({
      description:
        "Contact list a Find people run searched for. Null once the list is deleted.",
      example: "01960001-0001-7001-8001-000000000077",
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryContactsItem");

const transactionHistoryTopUpItemSchema = transactionHistoryBaseItemSchema
  .extend({
    kind: z.literal("topUp"),
    /**
     * A top up is only ever described by the credit bucket it created, so
     * the bucket's reference type is the source of the row's label.
     */
    bucketSource: z.string().nullable().openapi({
      description:
        "`CreditBucketReferenceType` of the bucket this top up created (STRIPE_TOPUP, STRIPE_FREE, STRIPE_SUBSCRIPTION_PERIOD, REFUND, ENTERPRISE_PERIOD, ENTERPRISE_TOP_UP, SIGNUP_BONUS, FREE, POLAR_SUBSCRIPTION_MONTH, PROJECT_TOP_UP, CMO_TESTER_CREDITS). Null when no bucket records one.",
      example: "STRIPE_TOPUP",
    }),
    refundedJobId: z.string().nullable().openapi({
      description:
        "Job this refund top up refunded, for deep-linking. Null for any other top up, or when the job no longer exists.",
      example: "job_123",
    }),
    refundedAgentId: z.string().nullable().openapi({
      description:
        "Agent that ran the refunded job, for deep-linking. Null when `refundedJobId` is null.",
      example: "agent_123",
    }),
    refundedTaskId: z.string().nullable().openapi({
      description:
        "Task whose payment this refund top up refunded, for deep-linking. Null for any other top up, or when the task no longer exists or is archived.",
      example: "tsk_123",
    }),
  })
  .extend(ledgerFields)
  .openapi("TransactionHistoryTopUpItem");

const transactionHistoryUnattributedItemSchema =
  transactionHistoryBaseItemSchema
    .extend({
      kind: z.literal("unattributed"),
      /**
       * No entity relation on the ledger row, so the only source signal left is
       * the credit bucket the spend drew from. Reported rather than guessed:
       * inventing an attribution here would be worse than an honest blank.
       */
      bucketSource: z.string().nullable().openapi({
        description:
          "Credit bucket the spend drew from, when a consumption row records one. Null when nothing about the source is known.",
        example: "STRIPE_SUBSCRIPTION_PERIOD",
      }),
    })
    .extend(ledgerFields)
    .openapi("TransactionHistoryUnattributedItem");

const transactionHistoryItemSchema = z
  .discriminatedUnion("kind", [
    transactionHistoryJobItemSchema,
    transactionHistoryImageItemSchema,
    transactionHistoryTaskItemSchema,
    transactionHistoryCoworkerItemSchema,
    transactionHistorySokoBotItemSchema,
    transactionHistorySeoChatItemSchema,
    transactionHistoryContactsItemSchema,
    transactionHistoryTopUpItemSchema,
    transactionHistoryUnattributedItemSchema,
  ])
  .openapi("TransactionHistoryItem");

export const transactionHistoryListSchema = z
  .array(transactionHistoryItemSchema)
  .openapi("TransactionHistoryList");

export const transactionHistoryListResponseExample = {
  data: [
    {
      kind: "job",
      id: "01960001-0001-7001-8001-000000000001",
      title: "Research competitors",
      description: "Research Agent",
      credits: 5,
      consumedAt: "2026-01-21T11:30:00.000Z",
      projectId: null,
      jobId: "job_123",
      agentId: "agent_123",
      agentName: "Research Agent",
      agentIcon: "https://example.com/research.svg",
      owner: {
        userId: "550e8400-e29b-41d4-a716-446655440002",
        name: "Bob Smith",
        image: null,
      },
      network: "mainnet",
      affectsBalance: true,
    },
    {
      kind: "topUp",
      id: "01960001-0001-7001-8001-000000000003",
      title: "Credit top up",
      description: null,
      credits: 1000,
      consumedAt: "2026-01-20T08:00:00.000Z",
      projectId: null,
      bucketSource: "STRIPE_TOPUP",
      refundedJobId: null,
      refundedAgentId: null,
      refundedTaskId: null,
      owner: {
        userId: "550e8400-e29b-41d4-a716-446655440002",
        name: "Bob Smith",
        image: null,
      },
      network: "mainnet",
      affectsBalance: true,
    },
    {
      kind: "unattributed",
      id: "01960001-0001-7001-8001-000000000002",
      title: "Credit consumption",
      description: null,
      credits: 12,
      consumedAt: "2026-08-31T09:12:00.000Z",
      projectId: null,
      bucketSource: "STRIPE_SUBSCRIPTION_PERIOD",
      owner: {
        userId: "550e8400-e29b-41d4-a716-446655440002",
        name: "Bob Smith",
        image: null,
      },
      network: "mainnet",
      affectsBalance: true,
    },
  ],
  meta: {
    timestamp: "2026-01-21T12:00:00.000Z",
    requestId: "550e8400-e29b-41d4-a716-446655440000",
    pagination: {
      cursor: null,
      limit: 20,
      total: 200,
      nextCursor: "01960001-0001-7001-8001-000000000002",
    },
  },
};

export type TransactionHistoryItem = z.infer<
  typeof transactionHistoryItemSchema
>;
export type TransactionHistoryKind = (typeof transactionHistoryKinds)[number];

export const transactionTotalSchema = z
  .object({
    credits: z.number().openapi({
      description:
        "Net credits taken by the matching rows: spends minus refunds and other top ups.",
      example: 12.5,
    }),
    count: z.number().int().openapi({
      description: "Matching ledger rows.",
      example: 3,
    }),
    network: z.enum(NETWORKS),
  })
  .openapi("TransactionTotal");

export const transactionDailySpendListSchema = z
  .array(
    z.object({
      date: z.string().openapi({
        description: "UTC day, YYYY-MM-DD",
        example: "2026-09-28",
      }),
      credits: z.number().openapi({
        description: "Credits spent that day. Top ups are not counted.",
        example: 12.5,
      }),
      network: z.enum(NETWORKS),
    }),
  )
  .openapi("TransactionDailySpendList");
