import {
  buildOrganizationDriveFilePathnameWithFolder,
  buildUserDriveFilePathnameWithFolder,
  clampDriveFileName,
  FILE_UPLOAD_MAX_SIZE_BYTES,
  resolveUserUploadContentType,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { RESULT_SNAPSHOTS_KEY } from "@/helpers/chat-result-metadata";
import {
  badRequest,
  conflict,
  notFound,
  payloadTooLarge,
  unprocessableEntity,
} from "@/helpers/error";
import { isPersonalSokoBot } from "@/helpers/soko-bot-kind";
import { createBlobUploadGrant } from "@/lib/blob-upload-grant";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { driveExists, driveHead, driveWriteStore } from "@/lib/drive-blob";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import { sanitizePersistedValue } from "@/lib/soko-bot/persisted-value";
import {
  chatRoomMessageInclude,
  withChatRoomReplyCounts,
} from "@/routes/v1/chats/rooms/helpers";
import { ADMIN_POST_MESSAGE_ACTION } from "@/schemas/admin-soko-bot-post.schema";
import { resolveChatResultReference } from "@/services/chat-result-preview.service";
import {
  activateDriveUploadResource,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";
import { IMAGE_STUDIO_DRIVE_FOLDER } from "@/services/image-studio-drive.service";
import { postSokoBotRoomMessage } from "@/services/soko-bot-chat.service";

/**
 * Platform admins speaking as a customer's Soko Bot: a file goes into the
 * bot's Drive folder the way Cuso's Studio files do, and a message posts as
 * the bot with that file's card, as a Cuso answer that previews a file does.
 * CMO shows the file under the message from the audit row
 * (`cmo-chat-work.service.ts`), since its chat reads work, not cards.
 */

async function liveBot(sokoBotId: string) {
  const bot = await prisma.sokoBot.findFirst({
    where: { id: sokoBotId, archivedAt: null, deletedAt: null },
    select: {
      id: true,
      userId: true,
      workspaceId: true,
      workspace: { select: { organizationId: true } },
    },
  });
  if (!bot) throw notFound("Soko Bot not found");
  return bot;
}

/** Where the bot keeps files: its organization's Drive, or its owner's. */
function botDrive(bot: Awaited<ReturnType<typeof liveBot>>) {
  const { organizationId } = bot.workspace;
  if (organizationId)
    return {
      key: {
        workspaceId: bot.workspaceId,
        scope: "organization" as const,
        ownerId: organizationId,
      },
      pathname: (name: string) =>
        buildOrganizationDriveFilePathnameWithFolder(
          organizationId,
          IMAGE_STUDIO_DRIVE_FOLDER,
          name,
        ),
    };
  if (bot.userId) {
    const userId = bot.userId;
    return {
      key: {
        workspaceId: bot.workspaceId,
        scope: "user" as const,
        ownerId: userId,
      },
      pathname: (name: string) =>
        buildUserDriveFilePathnameWithFolder(
          userId,
          IMAGE_STUDIO_DRIVE_FOLDER,
          name,
        ),
    };
  }
  throw unprocessableEntity("This Soko Bot has no Drive");
}

/** Where an upload named `filename` lands in the bot's Content Studio folder. */
export async function adminSokoBotUploadPathname(
  sokoBotId: string,
  filename: string,
): Promise<string> {
  return botDrive(await liveBot(sokoBotId)).pathname(
    clampDriveFileName(filename),
  );
}

/** True when `pathname` is a file name directly in the bot's Content Studio folder. */
export async function isAdminSokoBotUploadPathname(
  sokoBotId: string,
  pathname: string,
): Promise<boolean> {
  const name = pathname.split("/").pop() ?? "";
  if (!name) return false;
  return botDrive(await liveBot(sokoBotId)).pathname(name) === pathname;
}

/** A direct Blob upload into the bot's Content Studio folder. */
export async function createAdminSokoBotUpload(input: {
  sokoBotId: string;
  filename: string;
  contentType: string;
  size: number;
}) {
  if (input.size > FILE_UPLOAD_MAX_SIZE_BYTES)
    throw payloadTooLarge(
      `File is too large. Maximum size is ${FILE_UPLOAD_MAX_SIZE_BYTES} bytes.`,
    );
  const contentType = resolveUserUploadContentType(
    input.filename,
    input.contentType,
  );
  if (!contentType) throw badRequest("Unsupported content type");
  const drive = botDrive(await liveBot(input.sokoBotId));
  const displayName = clampDriveFileName(input.filename);
  const pathname = drive.pathname(displayName);
  if (await driveExists(pathname))
    throw conflict(
      `${displayName} already exists in ${IMAGE_STUDIO_DRIVE_FOLDER}: pick another name, or post with its fileId`,
    );
  const store = await driveWriteStore(pathname);
  const grant = await createBlobUploadGrant({
    pathname,
    access: store.access,
    contentType,
    maximumSizeInBytes: input.size,
    maxSizeBytes: FILE_UPLOAD_MAX_SIZE_BYTES,
    addRandomSuffix: false,
    token: store.token,
  });
  await reserveDriveUploadResource({
    key: { ...drive.key, pathname: grant.pathname },
    displayName,
    mimeType: contentType,
    sizeBytes: input.size,
  });
  return {
    uploadUrl: grant.uploadUrl,
    pathname: grant.pathname,
    access: grant.access,
    method: "PUT" as const,
    headers: { "Content-Type": contentType, "x-content-type": contentType },
    expiresAt: grant.expiresAt,
    maxSizeBytes: FILE_UPLOAD_MAX_SIZE_BYTES,
    addRandomSuffix: false,
  };
}

/** Activates an upload whose bytes landed; only the bot's own folder counts. */
export async function finalizeAdminSokoBotUpload(input: {
  sokoBotId: string;
  pathname: string;
}): Promise<{ resourceId: string }> {
  const drive = botDrive(await liveBot(input.sokoBotId));
  const name = input.pathname.split("/").pop() ?? "";
  if (!name || drive.pathname(name) !== input.pathname)
    throw notFound("No upload is pending at that path");
  const metadata = await driveHead(input.pathname);
  if (!metadata) throw notFound("No uploaded file at that path");
  const activated = await activateDriveUploadResource({
    key: { ...drive.key, pathname: input.pathname },
    sizeBytes: metadata.size,
    mimeType: metadata.contentType ?? "application/octet-stream",
  });
  if (!activated) throw notFound("No upload is pending at that path");
  nudgeFileIndexing();
  return { resourceId: activated.resourceId };
}

function clientMessageIdFor(operationId: string) {
  return `soko-bot:admin:${operationId}`;
}

/**
 * Posts `content` as the bot in one of its rooms, with the file's card when
 * `fileId` names a file in the bot's Drive. One message per `operationId`:
 * a replay returns the message the first call posted.
 */
export async function postAdminSokoBotMessage(input: {
  sokoBotId: string;
  roomId: string;
  operatorId: string;
  operationId: string;
  content: string;
  fileId?: string;
  reason: string;
  requestId?: string;
}): Promise<{ messageId: string; replayed: boolean }> {
  const bot = await liveBot(input.sokoBotId);
  const room = await prisma.chatRoom.findFirst({
    where: {
      id: input.roomId,
      archivedAt: null,
      organizationId: bot.workspace.organizationId,
      sokoBotMembers: { some: { sokoBotId: bot.id } },
    },
    select: {
      id: true,
      userMembers: {
        where: { access: "member" },
        select: { userId: true },
        take: 1,
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!room) throw notFound("Chat not found");
  const clientMessageId = clientMessageIdFor(input.operationId);
  const existing = await prisma.chatRoomMessage.findUnique({
    where: { roomId_clientMessageId: { roomId: room.id, clientMessageId } },
    select: { id: true, content: true },
  });
  if (existing) {
    if (existing.content !== input.content)
      throw conflict("This operationId already posted a different message");
    return { messageId: existing.id, replayed: true };
  }
  const snapshot = input.fileId
    ? await fileSnapshot({
        fileId: input.fileId,
        workspaceId: bot.workspaceId,
        // The file must be in the bot's workspace and readable by someone who
        // reads this chat: the owner, or on a shared bot the room's first
        // member. Each reader is checked again when the card is shown.
        readerUserId: bot.userId ?? room.userMembers[0]?.userId,
      })
    : null;
  const { messageId } = await postSokoBotRoomMessage({
    sokoBotId: bot.id,
    room: { id: room.id, mentionUserId: null },
    content: input.content,
    clientMessageId,
    ...(snapshot
      ? {
          metadata: {
            [RESULT_SNAPSHOTS_KEY]: sanitizePersistedValue([snapshot]),
          },
        }
      : {}),
    onPosted: async (tx, postedId) => {
      // Scoped like the message's key (per room), so the same operationId in
      // another room still gets its row. A replay returned above, so a clash
      // here is a real duplicate and fails the post rather than dropping it.
      await tx.sokoBotAdminAction.create({
        data: {
          operationId: `post-message:${bot.id}:${room.id}:${input.operationId}`,
          status: "SUCCEEDED",
          sokoBotId: bot.id,
          // The bot's owner; a shared bot has none, so the operator stands in.
          userId: isPersonalSokoBot(bot) ? bot.userId : input.operatorId,
          operatorId: input.operatorId,
          action: ADMIN_POST_MESSAGE_ACTION,
          targetId: postedId,
          reason: input.reason,
          after: { roomId: room.id, fileId: input.fileId ?? null },
          ...(input.requestId ? { requestId: input.requestId } : {}),
        },
      });
    },
  });
  return { messageId, replayed: false };
}

/** A posted message as the chat routes read it. */
export async function readPostedMessage(messageId: string) {
  const posted = await prisma.chatRoomMessage.findUniqueOrThrow({
    where: { id: messageId },
    include: chatRoomMessageInclude,
  });
  const [message = { ...posted, threadReplyCount: 0 }] =
    await withChatRoomReplyCounts(prisma, [posted]);
  return message;
}

async function fileSnapshot(input: {
  fileId: string;
  workspaceId: string;
  readerUserId: string | undefined;
}) {
  const missing = () => notFound("File not found in this Soko Bot's Drive");
  if (!input.readerUserId) throw missing();
  try {
    return await resolveChatResultReference({
      networkScope: createNetworkScope("mainnet"),
      reference: { kind: "file", id: input.fileId },
      actor: {
        userId: input.readerUserId,
        workspaceId: input.workspaceId,
        kind: "soko_bot",
      },
    });
  } catch (error) {
    if (error instanceof HTTPException && error.status === 404) throw missing();
    throw error;
  }
}
