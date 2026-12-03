import { z } from "@hono/zod-openapi";
import {
  CONTACT_CHANNEL_SOURCES,
  CONTACT_CHANNEL_TYPES,
  CONTACT_INTERACTION_CHANNELS,
  CONTACT_INTERACTION_DIRECTIONS,
  CONTACT_KINDS,
  CONTACT_LIST_COLORS,
  CONTACT_REPLY_STATES,
  CONTACT_SORT_FIELDS,
  CONTACT_STAGES,
  CONTACT_X_FOLLOWS,
  calendarDateSchema,
  contactFilterSchema,
} from "@sokosumi/utils";
import { dateTimeSchema } from "@/helpers/datetime";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";

export const contactStageSchema = z
  .enum(CONTACT_STAGES)
  .openapi("ContactStage");
export const contactKindSchema = z.enum(CONTACT_KINDS).openapi("ContactKind");
export const contactReplyStateSchema = z
  .enum(CONTACT_REPLY_STATES)
  .openapi("ContactReplyState");
export const contactChannelTypeSchema = z
  .enum(CONTACT_CHANNEL_TYPES)
  .openapi("ContactChannelType");
const contactListColorSchema = z
  .enum(CONTACT_LIST_COLORS)
  .openapi("ContactListColor");

export const contactPersonSchema = z
  .object({ id: z.string(), name: z.string(), image: z.string().nullable() })
  .openapi("ContactPerson");

export const contactChannelSchema = z
  .object({
    id: z.uuid(),
    type: contactChannelTypeSchema,
    value: z.string(),
    label: z.string().nullable(),
    isPrimary: z.boolean(),
    source: z.enum(CONTACT_CHANNEL_SOURCES).openapi("ContactChannelSource"),
    sourceUrl: z.string().nullable(),
    verified: z.boolean(),
    /** Audience on this channel when known, e.g. X followers. */
    followers: z.int().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("ContactChannel");

const contactListRefSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    color: contactListColorSchema,
    /** Put there by the background classifier, not by a person or a bot. */
    addedAutomatically: z.boolean(),
  })
  .openapi("ContactListRef");

export const contactKnownBySchema = contactPersonSchema
  .extend({
    interactionCount: z.int(),
    lastInteractionAt: dateTimeSchema.nullable(),
    /** They follow this teammate on X. */
    followsOnX: z.boolean(),
    /** This teammate follows them on X. */
    followedOnX: z.boolean(),
  })
  .openapi("ContactKnownBy");

export const contactScoreSchema = z
  .object({
    familiarity: z.int().min(0).max(100).openapi({
      description:
        "How well the reader knows them, 0–100, from the reader's own interactions: how many, whether they answer, meetings, how recent.",
    }),
    importance: z.int().min(0).max(100).nullable().openapi({
      description:
        "How much they matter to the reader, 0–100; null until judged.",
    }),
    importanceSource: z.enum(["JEV", "SOKO_BOT", "MANUAL"]).nullable(),
    importanceReason: z.string().nullable().openapi({
      description:
        "Why Jev judged it so, as comma-separated keys: decides, value, active, close, or noise.",
    }),
  })
  .openapi("ContactScore");

export const contactSchema = z
  .object({
    id: z.uuid(),
    /** The reader's own scores; null for someone they never met. */
    score: z.union([contactScoreSchema, z.null()]),
    name: z.string(),
    organization: z.string().nullable(),
    role: z.string().nullable(),
    location: z.string().nullable(),
    summary: z.string().nullable(),
    whyInteresting: z.string().nullable(),
    stage: contactStageSchema,
    kind: contactKindSchema,
    nextStep: z.string().nullable(),
    followUpAt: calendarDateSchema
      .nullable()
      .openapi({ example: "2026-11-02" }),
    avatarUrl: z.string().nullable(),
    customFields: z.record(z.string(), z.unknown()),
    firstContactAt: dateTimeSchema,
    lastContactAt: dateTimeSchema.nullable(),
    interactionCount: z.int(),
    lastInboundAt: dateTimeSchema.nullable(),
    awaitingReplySince: dateTimeSchema.nullable(),
    replyState: z.union([contactReplyStateSchema, z.null()]).openapi({
      description:
        "Where the latest outreach stands: AWAITING_REPLY for a week, then NO_REPLY; IN_CONVERSATION when they wrote or met within 30 days, REPLIED before that; null without directed interactions.",
    }),
    createdByUserId: z.string().nullable(),
    createdBySokoBotId: z.string().nullable(),
    mergedIntoId: z.uuid().nullable(),
    version: z.int(),
    archivedAt: dateTimeSchema.nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    channels: z.array(contactChannelSchema),
    lists: z.array(contactListRefSchema),
    knownBy: z.array(contactKnownBySchema),
    /** The workspace member this contact is, e.g. the reader themselves. */
    user: z.union([contactPersonSchema, z.null()]),
  })
  .openapi("Contact");

export const contactInteractionSchema = z
  .object({
    id: z.uuid(),
    contactId: z.uuid(),
    occurredAt: dateTimeSchema,
    channel: z
      .enum(CONTACT_INTERACTION_CHANNELS)
      .openapi("ContactInteractionChannel"),
    direction: z.union([
      z
        .enum(CONTACT_INTERACTION_DIRECTIONS)
        .openapi("ContactInteractionDirection"),
      z.null(),
    ]),
    summary: z.string(),
    sourceRef: z.string().nullable(),
    sourceUrl: z.string().nullable(),
    user: z.union([contactPersonSchema, z.null()]),
    sokoBot: z.union([
      z
        .object({ id: z.uuid(), name: z.string().nullable() })
        .openapi("ContactSokoBot"),
      z.null(),
    ]),
    createdAt: dateTimeSchema,
  })
  .openapi("ContactInteraction");

export const contactActivitySchema = z
  .object({
    id: z.uuid(),
    kind: z
      .enum([
        "CREATED",
        "UPDATED",
        "CHANNEL_ADDED",
        "CHANNEL_REMOVED",
        "MERGED",
        "ARCHIVED",
        "UNARCHIVED",
      ])
      .openapi("ContactActivityKind"),
    changes: z.record(z.string(), z.unknown()),
    user: z.union([contactPersonSchema, z.null()]),
    sokoBot: z.union([
      z.object({ id: z.uuid(), name: z.string().nullable() }),
      z.null(),
    ]),
    createdAt: dateTimeSchema,
  })
  .openapi("ContactActivity");

export const contactMergeSuggestionSchema = z
  .object({
    // Closed for shipped Apple builds: a new value would fail their contact read.
    reason: z.enum(["shared_channel", "same_name"]).openapi({
      description:
        "`same_name` is any duplicate group: the same name, or the same surname, first initial and company email domain. `GET /contacts/duplicates?contactId=` says which.",
    }),
    contactIds: z.array(z.uuid()),
  })
  .openapi("ContactMergeSuggestion");

export const contactDetailSchema = contactSchema
  .extend({
    recentInteractions: z.array(contactInteractionSchema),
    mergeSuggestions: z.array(contactMergeSuggestionSchema),
  })
  .openapi("ContactDetail");

export const contactUpsertResultSchema = z
  .object({
    contact: contactSchema,
    created: z.boolean(),
    changed: z.boolean(),
    mergeSuggestion: z.union([contactMergeSuggestionSchema, z.null()]),
  })
  .openapi("ContactUpsertResult");

export const contactInteractionResultSchema = z
  .object({
    interaction: contactInteractionSchema,
    created: z.boolean(),
  })
  .openapi("ContactInteractionResult");

export const contactListSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    color: contactListColorSchema,
    description: z.string().nullable(),
    kind: z.enum(["manual", "smart"]),
    smartFilter: z.union([contactFilterSchema, z.null()]),
    count: z.int(),
    createdByUserId: z.string().nullable(),
    createdBySokoBotId: z.string().nullable(),
    createdAutomatically: z.boolean(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("ContactList");

export const contactDuplicateGroupSchema = z
  .object({
    name: z.string(),
    reason: z.enum(["same_name", "same_company"]).openapi({
      description:
        "Why they were grouped: `same_name` (the same name, case and spacing ignored) or `same_company` (the same surname and first initial, with emails at the same company domain).",
    }),
    contacts: z.array(contactSchema),
  })
  .openapi("ContactDuplicateGroup");

export const contactImportResultSchema = z
  .object({
    rows: z.int(),
    created: z.int(),
    updated: z.int(),
    unchanged: z.int(),
    skipped: z.int(),
    listsCreated: z.int(),
    mergeSuggestions: z.array(contactMergeSuggestionSchema),
  })
  .openapi("ContactImportResult");

const booleanQuery = z.enum(["true", "false"]).optional();
const positiveDays = z.coerce.number().int().min(1).max(3650).optional();

/** `GET /contacts` and the CSV export: a contact filter spelled as query params. */
export const contactOrganizationSchema = z
  .object({
    name: z.string().openapi({ example: "Cardano Foundation" }),
    count: z.int().openapi({ example: 61, description: "Live contacts" }),
  })
  .openapi("ContactOrganization");

export const contactMapSchema = z
  .object({
    places: z.array(
      z
        .object({
          label: z.string().openapi({ example: "Zurich, Switzerland" }),
          latitude: z.number(),
          longitude: z.number(),
          contacts: z.array(
            z
              .object({
                id: z.uuid(),
                name: z.string(),
                kind: contactKindSchema,
                organization: z.string().nullable(),
                avatarUrl: z.string().nullable(),
              })
              .openapi("ContactMapContact"),
          ),
        })
        .openapi("ContactMapPlace"),
    ),
    unplaced: z.int().openapi({
      description: "Contacts with a location that names no place.",
    }),
    pending: z.int().openapi({
      description:
        "Contacts whose place is still being looked up; ask again shortly.",
    }),
    withoutLocation: z.int(),
  })
  .openapi("ContactMap");

export const contactListQuerySchema = cursorPaginationQuerySchema.extend({
  cursor: z.uuid().optional(),
  search: z.string().trim().min(1).max(200).optional(),
  company: z.string().trim().min(1).max(200).optional().openapi({
    description:
      "Only people at the company this name belongs to: any spelling of it, and colleagues on the same company email domain. Names come from `GET /contacts/organizations`.",
  }),
  stage: contactStageSchema.optional(),
  kind: contactKindSchema.optional(),
  replyState: contactReplyStateSchema.optional(),
  listId: z.uuid().optional().openapi({
    description: "A manual or smart list; a smart list applies its filter.",
  }),
  knownByUserId: z.string().min(1).max(200).optional(),
  knownByMe: booleanQuery,
  xFollow: z.enum(CONTACT_X_FOLLOWS).optional().openapi("ContactXFollowState", {
    description:
      "How they and the reader follow each other on X: FOLLOWS_YOU (not followed back), YOU_FOLLOW (they don't follow back) or MUTUAL.",
  }),
  lastContactAfter: z.iso.datetime({ offset: true }).optional(),
  lastContactBefore: z.iso.datetime({ offset: true }).optional(),
  lastContactOlderThanDays: positiveDays,
  createdWithinDays: positiveDays,
  followUpDue: booleanQuery,
  hasFollowUp: booleanQuery,
  hasChannel: contactChannelTypeSchema.optional(),
  hasInteractions: booleanQuery,
  organization: z.string().trim().min(1).max(200).optional().openapi({
    description: "Organization or company email domain contains this.",
  }),
  location: z.string().trim().min(1).max(200).optional(),
  role: z.string().trim().min(1).max(200).optional(),
  channelSource: z
    .enum(CONTACT_CHANNEL_SOURCES)
    .optional()
    .openapi({ description: "Has a channel found there, e.g. X followers." }),
  minInteractions: z.coerce.number().int().min(1).max(100_000).optional(),
  minFollowers: z.coerce.number().int().min(1).max(1_000_000_000).optional(),
  query: z.string().trim().min(1).max(300).optional().openapi({
    description:
      "Ranked search by words, typos and meaning over everything about a contact; orders by relevance and ignores `sort`.",
  }),
  mode: z.enum(["both", "words", "meaning"]).optional(),
  archived: booleanQuery,
  sort: z.enum(CONTACT_SORT_FIELDS).default("updatedAt"),
  direction: z.enum(["asc", "desc"]).optional(),
});

export type ContactListQuery = z.infer<typeof contactListQuerySchema>;

export const contactSuggestionSchema = z
  .object({
    id: z.uuid(),
    listId: z.uuid(),
    profileUrl: z.string(),
    name: z.string(),
    role: z.string().nullable(),
    organization: z.string().nullable(),
    location: z.string().nullable(),
    reason: z
      .string()
      .openapi({ description: "Why this person fits the list." }),
    status: z.enum(["SUGGESTED", "ADDED", "DISMISSED"]),
    contactId: z.uuid().nullable(),
    createdAt: dateTimeSchema,
  })
  .openapi("ContactSuggestion");

export const contactPeopleSearchInputSchema = z
  .object({
    brief: z.string().trim().min(3).max(1000).optional().openapi({
      description:
        "Who belongs in the list, in plain words. Saved as the list's description; without it the description is used. With size 1, the one person to find (a name, and where they work); the description stays.",
    }),
    size: z
      .union([z.literal(1), z.literal(10), z.literal(25)])
      .default(10)
      .openapi({
        description:
          "How many people to find; 1 looks for one particular person. Costs 0.5 credits per person found.",
      }),
  })
  .openapi("ContactPeopleSearchInput");

export const contactPeopleSearchResultSchema = z
  .object({
    found: z.int(),
    credits: z
      .number()
      .openapi({ description: "Credits taken; 0 when nobody was found." }),
    suggestions: z.array(contactSuggestionSchema),
  })
  .openapi("ContactPeopleSearchResult");

export const contactWebEnrichmentSchema = z
  .object({
    filled: z.array(z.string()).openapi({
      description:
        "Fields it filled: role, organization, location, summary, linkedin. Empty when the web did not say more.",
    }),
    sourceUrl: z
      .string()
      .nullable()
      .openapi({ description: "The page it read them from." }),
    credits: z
      .number()
      .openapi({ description: "Credits taken; 0 when nothing was filled." }),
  })
  .openapi("ContactWebEnrichment");

export const contactSuggestionIdsSchema = z
  .object({ ids: z.array(z.uuid()).min(1).max(100) })
  .openapi("ContactSuggestionIds");

export const contactCompanySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    domain: z.string().nullable(),
    website: z.string().nullable(),
    description: z.string().nullable(),
    industry: z.string().nullable(),
    size: z.string().nullable(),
    headquarters: z.string().nullable(),
    linkedinUrl: z.string().nullable(),
    whyItMatters: z.string().nullable(),
    enrichedAt: dateTimeSchema.nullable(),
    version: z.int(),
    people: z.int(),
    teammates: z
      .int()
      .openapi({ description: "Teammates who know someone there." }),
    interactions: z.int(),
    lastContactAt: dateTimeSchema.nullable(),
    warmth: z.enum(["warm", "cooling", "cold", "none"]).openapi({
      description:
        "warm: in touch within 30 days; cooling: within 180; cold: longer; none: never.",
    }),
    strongestStage: z.union([contactStageSchema, z.null()]),
    listIds: z
      .array(z.uuid())
      .openapi({ description: "The company lists it is on." }),
  })
  .openapi("ContactCompany");

export const contactCompanyListSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    color: contactListColorSchema,
    description: z.string().nullable(),
    count: z
      .int()
      .openapi({ description: "Companies on it that someone still works at." }),
    createdByUserId: z.string().nullable(),
    createdBySokoBotId: z.string().nullable(),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("ContactCompanyList");

export const contactCompanyDetailSchema = z
  .object({
    company: contactCompanySchema,
    people: z.array(contactSchema),
    morePeople: z.int(),
    teammates: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        people: z.int(),
        lastInteractionAt: dateTimeSchema,
      }),
    ),
    nextSteps: z.array(
      z.object({
        contactId: z.uuid(),
        name: z.string(),
        nextStep: z.string().nullable(),
        followUpAt: z.string().nullable(),
      }),
    ),
    recentInteractions: z.array(
      z.object({
        id: z.uuid(),
        contactId: z.uuid(),
        occurredAt: dateTimeSchema,
        channel: z.string(),
        direction: z.string().nullable(),
        summary: z.string(),
        user: z.union([
          z.object({ id: z.string(), name: z.string() }),
          z.null(),
        ]),
      }),
    ),
  })
  .openapi("ContactCompanyDetail");

export const contactLinkedInImportInputSchema = z
  .object({
    /** The text of LinkedIn's Connections.csv export, at most 5 MB. */
    csv: z.string().min(1).max(5_000_000),
  })
  .openapi("ContactLinkedInImportInput");

export const contactLinkedInImportResultSchema = z
  .object({
    /** Rows that named a LinkedIn profile. */
    connections: z.int(),
    created: z.int(),
    updated: z.int(),
    /** The "LinkedIn connections" list every imported person is on. */
    listId: z.uuid(),
  })
  .openapi("ContactLinkedInImportResult");

/** A Document in Files that tags a contact with an @ mention. */
export const contactDocumentSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    updatedAt: dateTimeSchema,
  })
  .openapi("ContactDocument");
