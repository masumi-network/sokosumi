import { z } from "@hono/zod-openapi";
import {
  CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH,
  CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE,
  MAX_LISTED_CHAT_REACTION_REACTORS,
  strictBody,
} from "@sokosumi/utils";
import { dateTimeSchema } from "@/helpers/datetime";
import { CHAT_SIGNAL_TAGS } from "@/lib/chat-signals/tags";
import { chatResultDescriptorSchema } from "@/schemas/chat-result-descriptor.schema";
import {
  chatRoomPresenceSchema,
  chatRoomSokoBotParticipantSchema,
} from "@/schemas/chat-room-participant.schema";

/**
 * Roster writes fan out to one row per id, so an unbounded array turns a
 * single request into an arbitrarily long transaction. These caps are far
 * above any real room and keep that bounded.
 */
const MAX_ROOM_MEMBERS = 500;
const MAX_ROOM_COWORKERS = 50;
const MAX_ROOM_SOKO_BOTS = 50;

/**
 * How many unread Threads a room lists for the sidebar before the overflow
 * row takes over. Three, because past that the channel list stops being a
 * list of channels (ADR-0037).
 */
export const CHAT_ROOM_UNREAD_THREAD_CAP = 3;

/**
 * How much of a parent message the list carries. A label shows far less, but
 * it is built from this after mention tokens and links are rewritten, and a
 * message that opens with a few of those is mostly markup: a short cut would
 * end inside a token and put a raw id on the row.
 */
export const CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS = 1000;

/**
 * Org-scoped channel create/update discoverability. Excludes `"matched"` —
 * matched channels are admin-created org-less rooms, not org channel writes.
 */
const orgChannelDiscoverabilitySchema = z
  .enum(["public", "private", "external"])
  .openapi("OrgChannelDiscoverability", {
    description:
      'Org channel discoverability: `"public"`, `"private"`, or `"external"`. Not `"matched"`.',
    example: "public",
  });

/**
 * Discoverable-list row discoverability. Always non-null.
 * Private rows only appear for organization owners/admins; external rows
 * appear for every org member (same as public). Matched is excluded —
 * org-less matched channels never appear in org discoverable lists.
 */
const discoverableChannelDiscoverabilitySchema = z
  .enum(["public", "private", "external"])
  .openapi("DiscoverableChannelDiscoverability", {
    description:
      '`"public"` and `"external"` for every org member; `"private"` only for organization owners and admins. Never `"matched"`.',
    example: "public",
  });

/** Room membership access values (Prisma column + OpenAPI enum). */
export const CHAT_ROOM_ACCESS = {
  MEMBER: "member",
  GUEST: "guest",
} as const;

export const chatRoomAccessSchema = z
  .enum([CHAT_ROOM_ACCESS.MEMBER, CHAT_ROOM_ACCESS.GUEST])
  .openapi("ChatRoomAccess");

const chatRoomUserParticipantSchema = z
  .object({
    id: z.string().openapi({ example: "user_123" }),
    name: z.string().openapi({ example: "Jane Doe" }),
    email: z.string().openapi({ example: "jane@example.com" }),
    image: z
      .string()
      .nullable()
      .openapi({ example: "https://example.com/avatar.png" }),
    presence: chatRoomPresenceSchema.openapi({ example: "online" }),
    /**
     * Guests on external channels are `"guest"`. Hosts and directs use
     * `"member"`. Optional for older payloads; Core always emits it.
     */
    access: chatRoomAccessSchema.optional().openapi({
      description:
        'Room membership kind: `"member"` (host-org participant) or `"guest"` (external channel only).',
      example: "member",
    }),
    /**
     * Room read receipt: this member's Room last-read. Null when they have
     * never opened the room, and null for everyone when the viewer is a
     * guest — read times do not cross the organization boundary. Absent on a
     * message sender, which is the same shape but not a roster entry.
     */
    lastReadAt: dateTimeSchema.nullable().optional().openapi({
      description:
        "Room last-read for this member (Room read receipt) on a room roster entry. Null when the member has never opened the room, and null for every member when the viewer's room access is `guest`. Absent on message senders.",
    }),
  })
  .openapi("ChatRoomUserParticipant");

const personFields = {
  id: z.string().openapi({ example: "user_123" }),
  name: z.string().openapi({ example: "Jane Doe" }),
  email: z.string().openapi({ example: "jane@example.com" }),
  image: z
    .string()
    .nullable()
    .openapi({ example: "https://example.com/avatar.png" }),
};

/** A human a Direct was started for who is no longer in it. Not a roster entry. */
const chatRoomFormerUserMemberSchema = z
  .object(personFields)
  .openapi("ChatRoomFormerUserMember");

/** Someone the reader may start a Personal Direct with (ADR-0059). */
export const chatPersonSchema = z.object(personFields).openapi("ChatPerson");

const chatRoomCoworkerParticipantSchema = z
  .object({
    id: z.string().openapi({ example: "cow_123" }),
    name: z.string().openapi({ example: "Elena" }),
    slug: z.string().openapi({ example: "elena" }),
    caption: z.string().nullable().openapi({ example: "Research partner" }),
    image: z
      .string()
      .nullable()
      .openapi({ example: "https://example.com/coworker.png" }),
    presence: chatRoomPresenceSchema.openapi({ example: "online" }),
  })
  .openapi("ChatRoomCoworkerParticipant");

/**
 * One unread Thread as a list row carries it: where opening it lands, what
 * to label it with and how much is unread. Left unnamed in OpenAPI so the
 * room's `unreadThreads` stays the inline shape clients already hold.
 */
const chatRoomUnreadThreadSchema = z.object({
  parentMessageId: z.string().uuid(),
  firstUnreadReplyId: z.string().uuid().openapi({
    description:
      "The oldest reply still unread in this Thread: where opening it lands.",
  }),
  parentContent: z.string().openapi({
    description: `The parent message's raw content, cut to ${CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS} characters. May hold mention tokens and may be empty; the client builds the label.`,
  }),
  unreadReplyCount: z.number().int().min(1),
  unreadMentionCount: z.number().int().min(0).default(0).openapi({
    description:
      "How many of this Thread's unread replies name the viewer. Counted from the replies, so a Look clears it; the room's unreadMentionCount is counted from notifications, which Room last-read clears.",
  }),
});

export const chatRoomSchema = z
  .object({
    id: z.string().uuid().openapi({
      description: "Room ID",
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    organizationId: z.string().nullable().openapi({
      description:
        "Organization that owns the room. Null for Personal Directs and for org-less matched channels (`discoverability=matched`).",
      example: "org_123",
    }),
    organizationName: z.string().nullable().openapi({
      description:
        "Host organization display name. Required for guest rows in list; may be null for personal directs.",
      example: "Acme Corp",
    }),
    organizationLogo: z.string().nullable().optional().openapi({
      description:
        "Host organization logo, on rooms of the sidebar's lists only. Null when it has none, and for personal rooms.",
      example: "https://example.com/acme.png",
    }),
    organizationWebsiteUrl: z.string().nullable().optional().openapi({
      description:
        "Host organization website, on rooms of the sidebar's lists only. Null when it has none, and for personal rooms.",
      example: "https://acme.com",
    }),
    name: z.string().openapi({ example: "Launch Room" }),
    slug: z.string().nullable().openapi({
      description:
        "Channel slug unique among Channels in the organization. Null for Directs.",
      example: "launch-room",
    }),
    kind: z.enum(["channel", "direct"]).openapi({ example: "channel" }),
    isSelfDirect: z.boolean().openapi({
      description:
        "Whether this is the owner's private, sole-human Personal Direct for notes.",
      example: false,
    }),
    directKey: z.string().nullable().openapi({
      description: "Deterministic key for direct rooms; null for normal rooms.",
      example: "user_123:user_456",
    }),
    isGroupDirect: z.boolean().openapi({
      description:
        "Whether this Direct was started for three or more humans. Only group Directs can carry a Group name; a group that later shrank stays one.",
      example: false,
    }),
    isReadOnly: z.boolean().openapi({
      description:
        "Whether this room takes no new messages, uploads or Reactions: a Direct whose every other participant has left it (for example through Organization exit), or the Channel of an archived or deleted shared Soko Bot. Its history stays readable, and members can still edit or delete their own messages. False for every other Channel.",
      example: false,
    }),
    groupName: z.string().nullable().openapi({
      description:
        "Group name shared by every member of a group Direct, shown in place of the member list. Null when unnamed, and always null for Channels and other Directs.",
      example: "Launch crew",
    }),
    topic: z.string().nullable().openapi({ example: "Weekly launch planning" }),
    // Inline nullable enum: direct rooms have no discoverability, so null is
    // part of this field and not of a shared component.
    discoverability: z
      .enum(["public", "private", "external", "matched"])
      .nullable()
      .openapi({
        description:
          'Channel discoverability: `"public"` (org-discoverable and self-joinable by any member), `"private"` (roster-only for plain members; organization owners/admins can still browse and self-join), `"external"` (org-discoverable / self-joinable for host members; outsiders join only via room invitation as guests), or `"matched"` (org-less, roster-only). Null for direct rooms.',
        example: "public",
      }),
    createdByUserId: z.string().openapi({ example: "user_123" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
    unreadCount: z.number().int().min(0).openapi({
      description:
        "Total unread from others: channelUnreadCount + threadUnreadCount. Prefer the two halves; this stays the sum for existing clients. Soft-deleted excluded. ADR-0013, ADR-0037.",
      example: 5,
    }),
    channelUnreadCount: z.number().int().min(0).default(0).openapi({
      description:
        "Room unread: non-self top-level messages after room lastReadAt. Excludes Thread replies. Drives sidebar bold. ADR-0037.",
      example: 2,
    }),
    threadUnreadCount: z.number().int().min(0).default(0).openapi({
      description:
        "Thread unread: non-self replies in Threads the viewer Participates in, after the per-Thread Look baseline (thread lastReadAt, else room join createdAt), less Muted threads that do not mention them. Surfaces on the Thread, never on the channel. ADR-0013, ADR-0030, ADR-0037.",
      example: 3,
    }),
    unreadThreadCount: z.number().int().min(0).default(0).openapi({
      description:
        "How many Threads in this room are Thread unread for the viewer. Counts Threads, where threadUnreadCount counts replies. States what `unreadThreads` leaves out past its cap. ADR-0037.",
      example: 4,
    }),
    unreadThreadMentionCount: z.number().int().min(0).default(0).openapi({
      description:
        "Unread Thread replies naming the viewer, across every unread Thread in this room, including those past the `unreadThreads` cap. Counted from the replies, so a Look clears it. SOK-1159.",
      example: 1,
    }),
    unreadThreads: z
      .array(chatRoomUnreadThreadSchema)
      .max(CHAT_ROOM_UNREAD_THREAD_CAP)
      .default([])
      .openapi({
        description: `Up to ${CHAT_ROOM_UNREAD_THREAD_CAP} unread Threads in this room, newest unread reply first, for the sidebar's inset rows. Same eligibility as threadUnreadCount. \`unreadThreadCount\` is the true number; this list is capped. ADR-0037.`,
      }),
    unreadMentionCount: z.number().int().min(0).openapi({
      description:
        "Unread @mention attentions for the current user in this room (CHAT notifications with referenceId=roomId). Cleared on mark-read.",
      example: 1,
    }),
    unreadNeedsYouCount: z.number().int().min(0).default(0).openapi({
      description:
        "Unread messages that ask something of the viewer: a question or a decision Jev read as addressed to them (chat signals). Cleared by reading, like unread.",
      example: 1,
    }),
    starredAt: dateTimeSchema.nullable().openapi({
      description:
        "Set while the current user has this room starred; null when not. A sort key, not the time of starring: starred rooms list oldest first, and `PUT /chats/rooms/starred` rewrites it.",
      example: "2026-08-02T12:00:00.000Z",
    }),
    pinnedMessageCount: z.number().int().min(0).default(0).openapi({
      description:
        "Number of Pinned messages on this Channel. Always 0 for Directs.",
      example: 1,
    }),
    mutedAt: dateTimeSchema.nullable().openapi({
      description:
        "When the current user muted this room. Null when unmuted. Muted rooms sort last, hide sidebar attention chrome, and skip CHAT mention notifications.",
      example: "2026-08-03T12:00:00.000Z",
    }),
    markedUnread: z.boolean().openapi({
      description:
        "True when the current user marked this room unread. Cleared on mark-read.",
      example: false,
    }),
    myAccess: chatRoomAccessSchema.openapi({
      description:
        "Caller's membership on this room. Guests are not host-org members.",
      example: "member",
    }),
    peerInActiveOrganization: z.boolean().default(false).openapi({
      description:
        "True when every other human on a Direct is a Member of the caller's active organization. False with no active organization.",
      example: false,
    }),
    userMembers: z.array(chatRoomUserParticipantSchema),
    formerUserMembers: z.array(chatRoomFormerUserMemberSchema).openapi({
      description:
        "Former members of a Direct: humans it was started for who are no longer in it, so a Direct whose peer left still shows who it was with. A deleted account is left out. Always empty for Channels.",
    }),
    coworkerMembers: z.array(chatRoomCoworkerParticipantSchema),
    sokoBotMembers: z.array(chatRoomSokoBotParticipantSchema),
  })
  .openapi("ChatRoom");

export const chatRoomPinnedMessageMutationSchema = z
  .object({
    messageId: z.string().uuid().openapi({
      description: "Pinned or unpinned message id.",
      example: "550e8400-e29b-41d4-a716-446655440001",
    }),
    pinnedMessageCount: z.number().int().min(0).openapi({
      description: "Current number of Pinned messages on this Channel.",
      example: 1,
    }),
  })
  .openapi("ChatRoomPinnedMessageMutation");

/** Far above any real starred list; bounds the one-row-per-id transaction. */
const MAX_STARRED_ROOMS = 500;

export const reorderStarredChatRoomsRequestSchema = z
  .object({
    roomIds: z
      .array(z.string().uuid())
      .max(MAX_STARRED_ROOMS)
      .openapi({
        description:
          "Starred room ids in the wanted order. Ids the caller has not starred in the active workspace are ignored; membership-visible starred rooms left out keep their relative order after the listed ones. Never stars or unstars a room.",
        example: ["550e8400-e29b-41d4-a716-446655440000"],
      }),
  })
  .openapi("ReorderStarredChatRoomsRequest");

export const starredChatRoomOrderSchema = z
  .object({
    roomId: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    starredAt: dateTimeSchema.openapi({
      description: "Sort key: starred rooms list oldest `starredAt` first.",
    }),
  })
  .openapi("StarredChatRoomOrder");

const roomMemberUserIdsSchema = z
  .array(z.string().min(1))
  .max(MAX_ROOM_MEMBERS)
  .optional()
  .openapi({
    description: "Organization member user IDs to add to the room.",
    example: ["user_123", "user_456"],
  });

const roomCoworkerIdsSchema = z
  .array(z.string().min(1))
  .max(MAX_ROOM_COWORKERS)
  .optional()
  .openapi({
    description: "Marketplace AI coworker IDs to add to the room.",
    example: ["cow_123"],
  });

const roomSokoBotIdsSchema = z
  .array(z.string().uuid())
  .max(MAX_ROOM_SOKO_BOTS)
  .optional()
  .openapi({
    description:
      "Personal assistant (Soko Bot) IDs to add to the room. Only the owner can add their assistant.",
    example: ["01960001-0001-7001-8001-000000000099"],
  });

export const channelSlugAvailabilitySchema = z
  .object({
    status: z.enum(["free", "taken"]).openapi({
      description:
        "Whether the sanitized Channel slug is free among Channels in the active organization, including private and archived Channels. Does not identify the occupant.",
      example: "free",
    }),
  })
  .openapi("ChannelSlugAvailability");

export const chatRoomKindSchema = z
  .enum(["channel", "direct"])
  .openapi("ChatRoomKind");

export const chatRoomListStatusSchema = z
  .enum(["active", "archived"])
  .openapi("ChatRoomListStatus");

export const createChatRoomRequestSchema = z
  .discriminatedUnion("kind", [
    // Strict: a guessed `visibility` or `external` key made a public channel
    // (SOKD-489). The 422 names it and the keys a channel takes.
    strictBody({
      kind: z.literal("channel").openapi({
        description:
          "Creates a named org channel. memberUserIds/coworkerIds seed the initial roster; they do not limit discoverability. Public and external channels are org-discoverable and self-joinable by any member (GET /chats/rooms/discoverable, POST /chats/rooms/{id}/members/me). Private channels stay roster-only for plain members; organization owners and admins can still browse and self-join them. External channels also allow guest invites (owner/admin create only).",
      }),
      name: z.string().trim().max(80).optional().openapi({
        description:
          "Channel display name (max 80). If omitted or blank, Core derives title-case words from the slug (`team-soko` → `Team Soko`).",
        example: "Launch Room",
      }),
      slug: z.string().optional().openapi({
        description:
          "Required Channel slug (max 80 after sanitize). Core sanitizes with kebab rules and rejects missing, empty-after-sanitize, or over-long values. Unique among Channels in the organization.",
        example: "launch-room",
      }),
      topic: z.string().trim().max(200).optional().openapi({
        example: "Launch planning with design and AI research partners",
      }),
      discoverability: orgChannelDiscoverabilitySchema
        .default("public")
        .optional()
        .openapi({
          description:
            'Channel discoverability. Defaults to `"public"` (org-discoverable / joinable by any member). `"private"` keeps the channel roster-only for plain members; organization owners and admins can still browse and self-join. `"external"` is org-discoverable for host members; guests join only via room invitation (owner/admin create only).',
          example: "public",
        }),
      memberUserIds: roomMemberUserIdsSchema,
      coworkerIds: roomCoworkerIdsSchema,
      sokoBotIds: roomSokoBotIdsSchema,
    }),
    strictBody({
      kind: z.literal("direct").openapi({
        description:
          "Creates or returns a direct room: one or more humans (1:1 or multi-human group), exactly one marketplace coworker, or exactly one personal assistant (Soko Bot). Human, coworker, and Soko Bot targets cannot be mixed. Human 1:1s and groups are Personal Directs in any workspace when every target shares an Organization or an External channel with the caller. Coworker/Soko Bot DMs with an active org are org-scoped. Coworker and Soko Bot DMs may be personal with no active org. Coworker API keys may create-or-get an org-scoped coworker 1:1 with memberUserIds: [target] and no coworkerIds (the actor is the coworker). Discoverability is not allowed on directs.",
      }),
      memberUserIds: roomMemberUserIdsSchema,
      coworkerIds: roomCoworkerIdsSchema,
      sokoBotIds: roomSokoBotIdsSchema,
    }),
  ])
  .openapi("CreateChatRoomRequest");

export const updateChatRoomRequestSchema = strictBody({
  name: z.string().trim().min(1).max(80).optional().openapi({
    example: "Launch Room",
  }),
  slug: z.string().optional().openapi({
    description: "Rejected. Channel slug is immutable after create.",
    example: "launch-room",
  }),
  topic: z.string().trim().max(200).nullable().optional().openapi({
    example: "Launch planning with design and AI research partners",
  }),
  discoverability: orgChannelDiscoverabilitySchema.optional().openapi({
    description:
      'Update channel discoverability. `"public"` makes the channel org-discoverable and self-joinable by any member; `"private"` hides it from the discoverable listing for plain members (organization owners/admins still see and can join it); `"external"` is org-discoverable for host members with guest invites. Converting away from `"external"` is blocked while guest members or pending invites exist.',
    example: "private",
  }),
  groupName: z.string().trim().max(80).nullable().optional().openapi({
    description:
      "Group name of a group Direct, and the only field a Direct accepts. Any member may set it; an empty string or null clears it. Rejected for Channels and for other Directs.",
    example: "Launch crew",
  }),
  // Older clients still send the roster here. It is ignored; members change
  // through POST /chats/rooms/{id}/members.
  memberUserIds: roomMemberUserIdsSchema.openapi({
    deprecated: true,
    description: "Ignored. Add members with POST /chats/rooms/{id}/members.",
  }),
  coworkerIds: roomCoworkerIdsSchema.openapi({
    deprecated: true,
    description: "Ignored. Add members with POST /chats/rooms/{id}/members.",
  }),
  sokoBotIds: roomSokoBotIdsSchema.openapi({
    deprecated: true,
    description: "Ignored. Add members with POST /chats/rooms/{id}/members.",
  }),
}).openapi("UpdateChatRoomRequest");

export const addChatRoomMembersRequestSchema = strictBody({
  userIds: roomMemberUserIdsSchema,
  coworkerIds: roomCoworkerIdsSchema,
  sokoBotIds: roomSokoBotIdsSchema,
})
  .refine(
    (body) =>
      (body.userIds?.length ?? 0) +
        (body.coworkerIds?.length ?? 0) +
        (body.sokoBotIds?.length ?? 0) >
      0,
    { message: "Name at least one member to add." },
  )
  .openapi("AddChatRoomMembersRequest");

export const discoverableChatRoomSchema = z
  .object({
    id: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    name: z.string().openapi({ example: "Launch Room" }),
    slug: z.string().openapi({ example: "launch-room" }),
    topic: z.string().nullable().openapi({ example: "Weekly launch planning" }),
    discoverability: discoverableChannelDiscoverabilitySchema,
    memberCount: z.number().int().min(0).openapi({ example: 12 }),
    createdByUserId: z.string().openapi({ example: "user_123" }),
    createdAt: dateTimeSchema,
    updatedAt: dateTimeSchema,
  })
  .openapi("DiscoverableChatRoom");

const chatRoomMentionStatusSchema = z
  .enum(["pending", "sent", "responded", "failed"])
  .openapi("ChatRoomMentionStatus");

const chatRoomMessageMentionSchema = z
  .object({
    id: z.string().uuid(),
    coworkerId: z.string().nullable(),
    sokoBotId: z.string().uuid().nullable(),
    status: chatRoomMentionStatusSchema,
    responseMessageId: z.string().uuid().nullable(),
  })
  .openapi("ChatRoomMessageMention");

const chatRoomMessageSenderSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("user"),
      user: chatRoomUserParticipantSchema,
    }),
    z.object({
      type: z.literal("coworker"),
      coworker: chatRoomCoworkerParticipantSchema,
    }),
    z.object({
      type: z.literal("sokoBot"),
      sokoBot: chatRoomSokoBotParticipantSchema,
    }),
    z.object({
      type: z.literal("unknown"),
    }),
    z.object({
      /** Core's own voice, such as the team stand-up's thread. */
      type: z.literal("system"),
      name: z.string().openapi({ example: "Stand-up" }),
    }),
  ])
  .openapi("ChatRoomMessageSender");

const chatRoomMessageReactorSchema = z
  .object({
    id: z.string().openapi({ example: "user_123" }),
    name: z.string().openapi({ example: "Jane Doe" }),
  })
  .openapi("ChatRoomMessageReactor");

const chatRoomMessageReactionSchema = z
  .object({
    emoji: z.string().min(1).max(24).openapi({ example: "👍" }),
    count: z.number().int().min(0).openapi({ example: 3 }),
    reactedByCurrentUser: z.boolean().openapi({ example: true }),
    reactors: z
      .array(chatRoomMessageReactorSchema)
      .max(MAX_LISTED_CHAT_REACTION_REACTORS)
      .openapi({
        description:
          "First reactors by createdAt ascending (capped). count may exceed reactors.length.",
        example: [{ id: "user_123", name: "Jane Doe" }],
      }),
  })
  .openapi("ChatRoomMessageReaction");

const chatRoomMessageQuoteAttachmentSchema = z
  .object({
    fileName: z.string().openapi({ example: "launch.png" }),
    url: z.string().openapi({ example: "https://blob.example/launch.png" }),
    mediaKind: z.enum(["image", "file"]).openapi({ example: "image" }),
  })
  .openapi("ChatRoomMessageQuoteAttachment");

/** Snapshot of a quoted room message, stored under metadata.quote and promoted on the DTO. */
const chatRoomMessageQuoteSchema = z
  .object({
    messageId: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    authorName: z.string().openapi({ example: "Jane Doe" }),
    snippet: z.string().openapi({
      example: "Can you summarize this launch risk?",
    }),
    attachment: z
      .union([chatRoomMessageQuoteAttachmentSchema, z.null()])
      .optional()
      .openapi({
        deprecated: true,
        description:
          "One attachment for shipped Mac builds: the first image, else the first file. Use `attachments`.",
      }),
    attachments: z
      .array(chatRoomMessageQuoteAttachmentSchema)
      .optional()
      .openapi({
        description:
          "Every file and image linked in the quoted message, in body order. Absent on an older quote that had none.",
      }),
    roomId: z.string().uuid().optional().openapi({
      description:
        "Source room of a message quoted from another room. Absent when the quoted message is in the same room.",
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
  })
  .openapi("ChatRoomMessageQuote");

const chatRoomMessageMembershipSubjectSchema = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("user"),
      id: z.string(),
      name: z.string(),
    }),
    z.object({
      type: z.literal("coworker"),
      id: z.string(),
      name: z.string(),
    }),
    z.object({
      type: z.literal("sokoBot"),
      id: z.string(),
      name: z.string(),
    }),
  ])
  .openapi("ChatRoomMessageMembershipSubject");

/** Durable Group name change under metadata.groupNameChange, promoted on the DTO. */
const chatRoomMessageGroupNameChangeSchema = z
  .object({
    action: z.enum(["named", "cleared"]),
    name: z.string().nullable().openapi({
      description: "The new Group name; null when it was cleared.",
      example: "Launch crew",
    }),
    actor: z.object({ id: z.string(), name: z.string() }),
  })
  .openapi("ChatRoomMessageGroupNameChange");

/** Durable channel join/leave snapshot under metadata.membership, promoted on the DTO. */
const chatRoomMessageMembershipSchema = z
  .object({
    action: z.enum(["joined", "left"]),
    subject: chatRoomMessageMembershipSubjectSchema,
    actor: z.object({ id: z.string(), name: z.string() }).optional().openapi({
      description:
        "Who added or removed the subject. Absent when the subject joined or left on their own.",
    }),
  })
  .openapi("ChatRoomMessageMembership");

/** One successful page preview stored under metadata.unfurls and promoted on the DTO. */
const chatRoomMessageUnfurlSchema = z
  .object({
    url: z.string().url().openapi({ example: "https://example.com/article" }),
    title: z.string().min(1).openapi({ example: "Example Article" }),
    description: z
      .string()
      .nullable()
      .openapi({ example: "A short summary of the page." }),
    imageUrl: z
      .string()
      .url()
      .nullable()
      .openapi({ example: "https://cdn.example.com/og.png" }),
    siteName: z.string().nullable().openapi({ example: "Example" }),
  })
  .openapi("ChatRoomMessageUnfurl");

/** A skill attached to a message, stored under metadata.skills and promoted on the DTO. The content goes only to the agents the message reaches. */
const chatRoomMessageSkillSchema = z
  .object({
    id: z.string().openapi({
      description: "skills.sh id: owner/repo/skill.",
      example: "vercel-labs/agent-skills/vercel-react-best-practices",
    }),
    name: z.string().openapi({ example: "vercel-react-best-practices" }),
    description: z.string().nullable().openapi({
      example: "React and Next.js performance guidelines.",
    }),
    url: z.string().url().openapi({
      example:
        "https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices",
    }),
  })
  .openapi("ChatRoomMessageSkill");

/** One skills.sh skill in the chat skill picker. */
export const chatSkillCatalogItemSchema = z
  .object({
    id: z.string().openapi({
      description: "skills.sh id: owner/repo/skill.",
      example: "vercel-labs/agent-skills/vercel-react-best-practices",
    }),
    name: z.string().openapi({ example: "vercel-react-best-practices" }),
    source: z.string().openapi({ example: "vercel-labs/agent-skills" }),
    description: z.string().nullable().openapi({
      example: "React and Next.js performance guidelines.",
    }),
    installs: z.number().int().openapi({ example: 761642 }),
  })
  .openapi("ChatSkillCatalogItem");

export const removeChatRoomMessageUnfurlRequestSchema = z
  .object({
    url: z.string().url().openapi({ example: "https://example.com/article" }),
  })
  .openapi("RemoveChatRoomMessageUnfurlRequest");

export const chatSignalTagSchema = z
  .enum(CHAT_SIGNAL_TAGS)
  .openapi("ChatSignalTag", {
    description:
      "What Jev read in a message: `question` (asks a named person), `needsDecision`, `commitment`, `blocker`, `decisionMade`, `announcement` (news for the whole room), `fyi`, `urgent`, `chitChat`, `workRequest`, `escalation` (an unhappy outside party; external channels only), `bug` (reports something broken), `review` (asks for feedback on something specific).",
  });

/**
 * Viewer-neutral, because it rides on realtime message events every member
 * receives: a client derives "needs you" from `addressedUserIds` and the
 * `question` / `needsDecision` tags.
 */
export const chatMessageSignalSchema = z
  .object({
    tags: z.array(chatSignalTagSchema).openapi({
      description:
        "Tags that apply: Jev's probability at or above the threshold, with readers' corrections on top. A guide for sorting and highlighting; it never hides a message.",
    }),
    probabilities: z
      .partialRecord(chatSignalTagSchema, z.number().min(0).max(1))
      .openapi({ description: "Jev's probability per tag, as it answered." }),
    addressedUserIds: z.array(z.string()).openapi({
      description:
        "Humans the message asks something of: its @mentions, the other person in a pair, or the one person Jev read it as addressed to.",
    }),
    commitmentDueAt: dateTimeSchema.nullable().openapi({
      description:
        "When a commitment said it would be done (end of that UTC day). Null without a commitment or a date.",
    }),
    loopClosedAt: dateTimeSchema.nullable().openapi({
      description:
        "When a reader closed this open loop, by making a Task of it or dismissing it.",
    }),
    loopTaskId: z.string().uuid().nullable(),
    correctedTags: z.array(chatSignalTagSchema).openapi({
      description: "Tags a reader corrected by hand.",
    }),
  })
  .openapi("ChatMessageSignal");

export const chatRoomMessageSchema = z
  .object({
    id: z.string().uuid(),
    roomId: z.string().uuid(),
    parentMessageId: z.string().uuid().nullable(),
    content: z.string(),
    resultPreviews: z.array(chatResultDescriptorSchema).max(6).optional(),
    createdAt: dateTimeSchema,
    deletedAt: dateTimeSchema.nullable(),
    editedAt: dateTimeSchema.nullable(),
    pinnedAt: dateTimeSchema.nullable().openapi({
      description:
        "When this message was pinned in its Channel. Null when not pinned or deleted; always null for Directs and thread replies.",
      example: null,
    }),
    sender: chatRoomMessageSenderSchema,
    mentions: z.array(chatRoomMessageMentionSchema),
    reactions: z.array(chatRoomMessageReactionSchema),
    threadReplyCount: z.number().int().min(0),
    threadUnreadReplyCount: z.number().int().min(0).optional().openapi({
      description:
        "Non-self replies under this parent the viewer has not cleared: Participant-gated and mute-gated, after the per-thread look baseline. 0 for lurkers and for viewers with no unread. Present only on the message list; absent from realtime events and single-message responses, which do not compute it. ADR-0013, ADR-0030, ADR-0037.",
      example: 2,
    }),
    threadLastReplyAt: dateTimeSchema.nullable(),
    threadRepliers: z
      .array(chatRoomMessageSenderSchema)
      .max(3)
      .optional()
      .openapi({
        description:
          "Up to three distinct reply senders, in the order they first replied. Drawn from the newest dozen replies, so in a longer thread someone who only replied earlier can be left out. Empty when the message has no replies; absent on client-built messages.",
      }),
    metadata: z.record(z.string(), z.any()).nullable(),
    quote: z.union([chatRoomMessageQuoteSchema, z.null()]),
    membership: z.union([chatRoomMessageMembershipSchema, z.null()]),
    groupNameChange: z.union([chatRoomMessageGroupNameChangeSchema, z.null()]),
    unfurls: z.array(chatRoomMessageUnfurlSchema).max(3).nullable().openapi({
      description:
        "Link preview cards scraped from message URLs (absent while pending).",
    }),
    skills: z.array(chatRoomMessageSkillSchema).max(3).optional().openapi({
      description:
        "Skills the sender attached. The skill content is delivered to the coworkers and Soko Bots the message reaches, never to readers.",
    }),
    signal: z.union([chatMessageSignalSchema, z.null()]).optional().openapi({
      description:
        "Jev's reading of the message (chat signals). Null until it is tagged, and for messages that are never tagged: those from coworkers and Soko Bots, very short ones, and Directs whose people did not all opt in.",
    }),
  })
  .openapi("ChatRoomMessage");

export const chatRoomPinnedMessageListItemSchema = z
  .object({
    messageId: z.string().uuid(),
    pinnedAt: dateTimeSchema,
    pinnedBy: z
      .object({
        id: z.string(),
        name: z.string(),
      })
      .nullable(),
    // Reuse the fields without making the named ChatRoomMessage nullable.
    // A nullable object also avoids standalone null schemas in generated clients.
    message: z.object(chatRoomMessageSchema.shape).nullable(),
  })
  .openapi("ChatRoomPinnedMessageListItem");

export const chatSavedMessageMutationSchema = z
  .object({
    messageId: z.string().uuid(),
    saved: z.boolean().openapi({
      description: "Whether the message is now on the reader's Saved list.",
    }),
  })
  .openapi("ChatSavedMessageMutation");

export const chatSavedMessageListItemSchema = z
  .object({
    messageId: z.string().uuid(),
    savedAt: dateTimeSchema,
    message: z.object(chatRoomMessageSchema.shape),
  })
  .openapi("ChatSavedMessageListItem");

export const createChatRoomMessageRequestSchema = z
  .object({
    content: z
      .string()
      .trim()
      .max(CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH, {
        error: CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE,
      })
      .openapi({
        description:
          "Message body (Markdown). `![alt](https://...)` and bare image/GIF links show as images. May be empty only when `quote` is set: a quote can be the whole message.",
        example: "@coworker:elena Can you summarize this launch risk?",
      }),
    mentionedCoworkerIds: z
      .array(z.string().min(1))
      .optional()
      .openapi({
        example: ["cow_123"],
      }),
    mentionedSokoBotIds: z
      .array(z.string().uuid())
      .optional()
      .openapi({
        description: "Personal assistants addressed in the message.",
        example: ["01960001-0001-7001-8001-000000000099"],
      }),
    mentionedUserIds: z
      .array(z.string().min(1))
      .optional()
      .openapi({
        description:
          "Human room members addressed in the message. Validated against room membership; does not create ChatRoomMention rows or AI dispatch.",
        example: ["user_123"],
      }),
    parentMessageId: z.string().uuid().optional().openapi({
      description: "Root message ID when posting a threaded reply.",
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    quote: z
      .object({
        messageId: z.string().uuid().openapi({
          example: "550e8400-e29b-41d4-a716-446655440000",
        }),
        roomId: z.string().uuid().optional().openapi({
          description:
            "Room the quoted message is in, when it is not this room. User senders only. Allowed when the sender can read that room and every user member of this room is also a member of it; anything else is a 400.",
          example: "550e8400-e29b-41d4-a716-446655440001",
        }),
      })
      .optional()
      .openapi({
        description:
          "Quote another message. Snapshot is stored in metadata.quote; does not set parentMessageId.",
      }),
    clientMessageId: z.string().trim().min(1).max(128).optional().openapi({
      description:
        "Opaque client turn id. Retries of the same send reuse this so concurrent or replayed POSTs create at most one row per room (unique on roomId + clientMessageId).",
      example: "019fbee7-676b-771f-ab7a-998f25f1f16b",
    }),
    skillIds: z
      .array(z.string().trim().min(1).max(200))
      .max(3)
      .optional()
      .openapi({
        description:
          "skills.sh skills (owner/repo/skill) to attach. User senders only. Core snapshots each SKILL.md and hands it to the coworkers and Soko Bots the message reaches.",
        example: ["vercel-labs/agent-skills/vercel-react-best-practices"],
      }),
    pageContext: z
      .object({
        title: z.string().trim().min(1).max(80).openapi({
          description: "The page's name as the sender sees it.",
          example: "Calendar",
        }),
        path: z.string().trim().min(1).max(200).openapi({
          description: "The page's address in the sending app.",
          example: "/calendar",
        }),
        summary: z.string().trim().max(500).optional().openapi({
          description: "What the page shows, in a sentence.",
          example: "The month's posts by day, each opening its draft.",
        }),
      })
      .optional()
      .openapi({
        description:
          "The page the sender is on in the app they write from. User senders only. Stored in metadata and handed to the Soko Bots the message reaches, so a question about this page is read as one; never shown to readers.",
      }),
  })
  .refine((body) => body.content.length > 0 || body.quote !== undefined, {
    path: ["content"],
    error: "Message is required.",
  })
  .openapi("CreateChatRoomMessageRequest");

export const updateChatRoomMessageRequestSchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1)
      .max(CHAT_ROOM_MESSAGE_CONTENT_MAX_LENGTH, {
        error: CHAT_ROOM_MESSAGE_CONTENT_TOO_LONG_MESSAGE,
      })
      .openapi({
        description:
          "Message body (Markdown). `![alt](https://...)` and bare image/GIF links show as images.",
        example: "Fixed typo in the launch summary",
      }),
  })
  .openapi("UpdateChatRoomMessageRequest");

/**
 * Archiving and leaving both make the room unreachable for the caller, so
 * echoing the whole room back would describe something they can no longer
 * read. These report only what changed.
 */
export const archivedChatRoomSchema = z
  .object({
    id: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    archivedAt: dateTimeSchema,
  })
  .openapi("ArchivedChatRoom");

export const leftChatRoomSchema = z
  .object({
    id: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    remainingUserMemberCount: z.number().int().min(0).openapi({
      description:
        "Human members left in the room after the caller leaves. Zero only for org-less matched channels, which auto-archive when the last member leaves. Organization rooms keep the last member (archive instead).",
      example: 3,
    }),
  })
  .openapi("LeftChatRoom");

/**
 * Restore clears archivedAt and returns the live room again. Full ChatRoom
 * shape so the client can navigate without a second fetch.
 */
export const restoredChatRoomSchema = chatRoomSchema;

/**
 * A top-level room message that has ≥1 non-deleted reply, with per-user look
 * metadata. `unreadReplyCount` is Participant-gated (ADR-0013): never-looked
 * Participants can be > 0; lurkers are 0. Same set as room unread's thread
 * slice, `unread=true`, and Mark all.
 */
export const chatRoomThreadSchema = z
  .object({
    parentMessage: chatRoomMessageSchema,
    replyCount: z.number().int().min(1).openapi({
      description: "Non-deleted replies under this parent.",
      example: 5,
    }),
    lastReplyAt: dateTimeSchema.openapi({
      description: "createdAt of the newest non-deleted reply.",
      example: "2026-07-02T12:00:00.000Z",
    }),
    unreadReplyCount: z.number().int().min(0).openapi({
      description:
        "Non-deleted replies from others after the dual-baseline look, only when the viewer is a Participant (parent author, remaining reply, or remaining user mention) and has not muted this thread. Replies that name the viewer count even in a muted thread. Zero for lurkers, including never-looked lurkers.",
      example: 2,
    }),
    lastUnreadReplyAt: dateTimeSchema.nullable().openapi({
      description:
        "createdAt of the newest qualifying unread reply, or null when none.",
      example: "2026-07-02T12:00:00.000Z",
    }),
    hasLooked: z.boolean().openapi({
      description:
        "True when the viewer has a ChatRoomThreadReadState row for this parent. Never-looked threads are false even when replyCount > 0.",
      example: true,
    }),
    mutedAt: dateTimeSchema.nullable().openapi({
      description:
        "When the viewer muted this thread, or null when they have not. A muted thread stops counting toward room unread and stops writing CHAT notifications for them; replies that name them still do. Mute does not change whether they Participate.",
      example: "2026-07-02T12:00:00.000Z",
    }),
  })
  .openapi("ChatRoomThread");

/** Result of marking a thread parent as looked (ThreadPanel open). */
export const chatRoomThreadReadStateSchema = z
  .object({
    parentMessageId: z.string().uuid().openapi({
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
    lastReadAt: dateTimeSchema,
  })
  .openapi("ChatRoomThreadReadState");

/** Result of marking every unread thread in a room as looked. */
export const chatRoomThreadsMarkAllSchema = z
  .object({
    markedCount: z.number().int().min(0).openapi({
      description: "Number of parent threads whose look state was upserted.",
      example: 3,
    }),
  })
  .openapi("ChatRoomThreadsMarkAll");

/**
 * An unread Thread in any of the reader's rooms, for the Threads view
 * (SOK-1159). The room's own unread Thread row, plus the room it is in.
 */
export const chatUnreadThreadSchema = chatRoomUnreadThreadSchema
  .extend({
    roomId: z.string().uuid().openapi({
      description: "The room the Thread is in.",
    }),
    lastUnreadAt: dateTimeSchema.openapi({
      description:
        "When the newest unread reply in this Thread came (a responded coworker mention's answer time where later). The list ranks by it.",
    }),
  })
  .openapi("ChatUnreadThread");

/**
 * A Thread the reader is part of with nothing unread, for the Threads view's
 * Earlier group (SOK-1159).
 */
export const chatEarlierThreadSchema = z
  .object({
    roomId: z.string().uuid(),
    parentMessageId: z.string().uuid(),
    parentContent: z.string().openapi({
      description: `The parent message's raw content, cut to ${CHAT_ROOM_UNREAD_THREAD_CONTENT_CHARS} characters. May hold mention tokens and may be empty; the client builds the label.`,
    }),
    replyCount: z.number().int().min(1),
    lastReplyAt: dateTimeSchema,
    lastReplyId: z.string().uuid().openapi({
      description: "The Thread's newest reply: where opening it lands.",
    }),
  })
  .openapi("ChatEarlierThread");

/** One unread Thread's reply count, without the parent message. */
const chatRoomThreadUnreadReplyCountSchema = z
  .object({
    parentMessageId: z.string().uuid(),
    unreadReplyCount: z.number().int().min(1),
  })
  .openapi("ChatRoomThreadUnreadReplyCount");

/**
 * Unread threads in a room with each one's reply count. Same
 * Participant-gated set as `unread=true`, without hydrating parents.
 */
export const chatRoomThreadsUnreadCountSchema = z
  .object({
    count: z.number().int().min(0).openapi({
      description:
        "Number of unread threads (`unreadReplyCount >= 1`, Participant-gated dual-baseline). Equals `threads.length`.",
      example: 4,
    }),
    threads: z.array(chatRoomThreadUnreadReplyCountSchema).openapi({
      description:
        "Every unread thread in the room with its `unreadReplyCount`. A thread absent from the list has no unread replies for the viewer.",
    }),
  })
  .openapi("ChatRoomThreadsUnreadCount");

export type ChatRoom = z.infer<typeof chatRoomSchema>;
export type DiscoverableChatRoom = z.infer<typeof discoverableChatRoomSchema>;
export type ChatRoomMessage = z.infer<typeof chatRoomMessageSchema>;
export type ChatRoomMessageQuote = z.infer<typeof chatRoomMessageQuoteSchema>;
export type ChatRoomMessageUnfurl = z.infer<typeof chatRoomMessageUnfurlSchema>;
export type ChatRoomMessageSkill = z.infer<typeof chatRoomMessageSkillSchema>;
export type ChatRoomMessageMembership = z.infer<
  typeof chatRoomMessageMembershipSchema
>;
export type ChatRoomThread = z.infer<typeof chatRoomThreadSchema>;
export type ChatRoomThreadReadState = z.infer<
  typeof chatRoomThreadReadStateSchema
>;
export type ChatRoomThreadsMarkAll = z.infer<
  typeof chatRoomThreadsMarkAllSchema
>;
export type ChatUnreadThread = z.infer<typeof chatUnreadThreadSchema>;
export type ChatRoomThreadsUnreadCount = z.infer<
  typeof chatRoomThreadsUnreadCountSchema
>;
