"use client";

import type {
  ChatRoomCoworkerParticipant,
  ChatRoomMessage,
  ChatRoomSokoBotParticipant,
  ChatRoomUserParticipant,
} from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";

import { listThreadMessagesAction } from "@/app/chat/actions";
import {
  loadAllThreadReplies,
  threadDocumentFileName,
  threadDocumentMarkdown,
} from "@/app/chat/utils/thread-document";
import { Button } from "@/components/ui/button";
import type { DriveWorkspaceStore } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { chatRoomMessageHref } from "@/lib/utils/notification-href";
import { invalidateDrive } from "@/queries/drive";

/** Tries with a numbered name when the first is taken, as Files has no overwrite. */
const MAX_NAME_ATTEMPTS = 5;

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Saves the open thread, parent and every reply, as a Markdown Document in
 * `store`, then opens it. The caller picks a store whose readers can all read
 * the thread (`threadDocumentStore`).
 */
export function ThreadSaveDocumentButton({
  roomId,
  store,
  parentMessage,
  usersById,
  coworkersById,
  sokoBotsById,
}: {
  roomId: string;
  store: DriveWorkspaceStore;
  parentMessage: ChatRoomMessage;
  usersById?: Map<string, Pick<ChatRoomUserParticipant, "id" | "name">>;
  coworkersById: Map<string, ChatRoomCoworkerParticipant>;
  sokoBotsById?: Map<string, ChatRoomSokoBotParticipant>;
}) {
  const t = useTranslations("App.Channels.Thread");
  const format = useFormatter();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isSaving, startTransition] = useTransition();

  async function save() {
    const replies = await loadAllThreadReplies(async (cursor) => {
      const result = await listThreadMessagesAction(roomId, parentMessage.id, {
        cursor,
      });
      if (!result.ok) throw new Error("Could not load thread replies");
      return result.value;
    });
    const names = new Map<string, string>();
    for (const map of [usersById, coworkersById, sokoBotsById]) {
      for (const [id, member] of map ?? []) {
        if (member.name) names.set(id, member.name);
      }
    }
    const { title, markdown } = threadDocumentMarkdown({
      parent: parentMessage,
      replies,
      names,
      threadUrl: `${window.location.origin}${chatRoomMessageHref(roomId, parentMessage.id)}`,
      labels: {
        openThread: t("documentOpenThread"),
        fallbackTitle: t("documentFallbackTitle"),
      },
      formatTime: (date) => format.dateTime(date, "dateTimeMedium"),
    });

    const day = localDay(new Date());
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
      const name = threadDocumentFileName(title, day, attempt);
      try {
        const result = await uploadDriveFile(
          new File([markdown], name, { type: "text/markdown" }),
          store,
        );
        void invalidateDrive(queryClient, store);
        if (result.resourceId) {
          router.push(`/documents/${result.resourceId}`);
        } else {
          // The bytes are stored, so a retry would only make a second copy.
          toast.error(t("saveDocumentNotOpened"), {
            action: {
              label: t("openFiles"),
              onClick: () => router.push("/drive?view=workspace"),
            },
          });
        }
        return;
      } catch (error) {
        if (!isDriveFileUploadDuplicate(error)) throw error;
      }
    }
    throw new Error("No free name for the thread Document");
  }

  function handleClick() {
    startTransition(async () => {
      try {
        await save();
      } catch {
        toast.error(t("saveDocumentFailed"));
      }
    });
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="size-10 md:size-8 rounded-full"
      aria-label={t("saveDocument")}
      title={t("saveDocument")}
      onClick={handleClick}
      loading={isSaving}
      data-testid="thread-panel-save-document"
    >
      <FileText className="size-4" aria-hidden />
    </Button>
  );
}
