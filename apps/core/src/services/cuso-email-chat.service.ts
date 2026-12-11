import {
  downloadReceivedEmailFile,
  listReceivedEmailAttachments,
  type ReceivedEmail,
} from "@/clients/email.client";
import { uploadUserChatRoomFile } from "@/lib/blob";
import {
  CUSO_EMAIL_ATTACHMENT_MAX_BYTES,
  pickEmailAttachments,
} from "@/lib/cuso-email/attachments";
import { newEmailText } from "@/lib/cuso-email/body";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  cusoSharedRoomId,
  postCusoMemberMessage,
} from "@/services/cuso-room-message.service";

/**
 * Posts a verified, routed email into its Cuso's shared room as the sender's
 * own member message (`source: "email"`), which runs Cuso's turn through the
 * chat mention dispatch (ADR 0093). The thread's first email is a top-level
 * message and becomes the thread's root; later emails reply under it. The
 * email is then POSTED with its chat message. Returns null when the email is
 * not a RECEIVED one in a ROUTED thread. A repeated call posts nothing new:
 * the message's client id is `email:<providerEmailId>`.
 */
export async function postCusoInboundEmail(
  messageId: string,
  email: ReceivedEmail,
): Promise<{ threadId: string; chatMessageId: string } | null> {
  const row = await prisma.cusoEmailMessage.findUnique({
    where: { id: messageId },
    select: {
      providerEmailId: true,
      status: true,
      thread: {
        select: {
          id: true,
          userId: true,
          sokoBotId: true,
          state: true,
          roomId: true,
          rootChatMessageId: true,
        },
      },
    },
  });
  const thread = row?.thread;
  if (
    row?.status !== "RECEIVED" ||
    thread?.state !== "ROUTED" ||
    !thread.sokoBotId
  )
    return null;

  const roomId = await cusoSharedRoomId(thread.sokoBotId);
  const parentMessageId =
    thread.roomId === roomId ? thread.rootChatMessageId : null;
  const files =
    email.attachmentCount > 0
      ? await storeAttachments(email.id, thread.userId, roomId)
      : { links: [], leftOut: [] };
  const content = [
    parentMessageId === null && email.subject.trim()
      ? `Subject: ${email.subject.trim()}`
      : null,
    newEmailText(email.text, email.html),
    ...files.links,
    files.leftOut.length > 0
      ? `Not attached: ${files.leftOut.join(", ")}`
      : null,
  ]
    .filter((part) => part)
    .join("\n\n");

  const posted = await postCusoMemberMessage({
    sokoBotId: thread.sokoBotId,
    userId: thread.userId,
    content,
    source: "email",
    clientMessageId: `email:${row.providerEmailId}`,
    metadata: { email_thread_id: thread.id },
    parentMessageId,
  });

  await prisma.$transaction(async (tx) => {
    if (parentMessageId === null) {
      // Only while no other email of the thread became its root first.
      await tx.cusoEmailThread.updateMany({
        where: {
          id: thread.id,
          roomId: thread.roomId,
          rootChatMessageId: thread.rootChatMessageId,
        },
        data: { roomId, rootChatMessageId: posted.messageId },
      });
    }
    await tx.cusoEmailMessage.updateMany({
      where: { id: messageId, status: "RECEIVED" },
      data: { status: "POSTED", chatMessageId: posted.messageId },
    });
  });
  return { threadId: thread.id, chatMessageId: posted.messageId };
}

/**
 * Stores the email's files as the sender's chat attachments in Cuso's room:
 * markdown links, which `withAttachmentNote` lists for Cuso, and the names
 * of the files left out. A file that fails to store is left out, not retried.
 */
async function storeAttachments(
  emailId: string,
  userId: string,
  roomId: string,
): Promise<{ links: string[]; leftOut: string[] }> {
  const { kept, leftOut } = pickEmailAttachments(
    await listReceivedEmailAttachments(emailId),
  );
  const links: string[] = [];
  for (const attachment of kept) {
    try {
      const bytes = await downloadReceivedEmailFile(
        attachment.downloadUrl,
        CUSO_EMAIL_ATTACHMENT_MAX_BYTES,
      );
      const url = await uploadUserChatRoomFile(userId, roomId, {
        filename: attachment.filename,
        contentType: attachment.contentType,
        bytes,
      });
      links.push(`[${linkLabel(attachment.filename)}](${url})`);
    } catch (error) {
      emitCoreWarning(
        {
          operation: "cuso_email_attachment",
          cusoEmail: { providerEmailId: emailId, attachmentId: attachment.id },
        },
        {
          message: "Could not attach a file from an email to Cuso",
          why: "Downloading it from Resend or storing it in Blob failed",
          fix: "The email was posted without it and names it as not attached.",
        },
        { failure: messageSafeErrorFields(error) },
      );
      leftOut.push(attachment.filename);
    }
  }
  return { links, leftOut };
}

/** A file name as a markdown link label (`chatRoomFileLinks` reads it back). */
function linkLabel(filename: string): string {
  return filename.replace(/[[\]]/g, "").slice(0, 500) || "attachment";
}
