"use client";

import {
  escapeMarkdownLinkLabel,
  sanitizeDriveFileName,
} from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  contentUrl,
  type DriveWorkspaceStore,
  driveStoreForActiveWorkspace,
  listDriveItems,
} from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { invalidateDrive } from "@/queries/drive";
import { taskResultDocumentName } from "./task-result-document-name";

/**
 * The Task a saved Document comes from: its name titles the file, the file joins its project, and it goes to
 * the Files of the workspace the Task sits in (`workspaceOrganizationId`, null for a personal workspace).
 */
type Source = {
  taskId: string;
  title: string;
  identifier: string | null;
  projectId: string | null;
  workspaceOrganizationId: string | null;
};

/** Names tried before giving up: the Task's name, then numbered copies when other files hold it. */
const MAX_NAMES = 5;

/**
 * The Document already saved from this Task under `name`, if the file that holds the name is one: Files lists
 * the stored (sanitized) basename, and only its catalog metadata carries the resource id. A file is this
 * Task's when its text links back to the Task.
 */
async function findSavedDocument(
  store: DriveWorkspaceStore,
  name: string,
  taskLink: string,
): Promise<string | undefined> {
  const stored = sanitizeDriveFileName(name);
  const items = await listDriveItems({
    ...store,
    q: stored,
    includeCatalogMetadata: true,
  });
  const id = items.flatMap((item) =>
    item.type === "file" && item.name === stored && item.resourceId
      ? [item.resourceId]
      : [],
  )[0];
  if (!id) return undefined;
  const response = await fetch(contentUrl({ resourceId: id, store }));
  if (!response.ok) return undefined;
  return (await response.text()).includes(taskLink) ? id : undefined;
}

/**
 * Saves a Task's result as an editable Markdown Document in the root of its workspace's Files, tagged with the
 * Task's project. Saving again finds this Task's Document and opens it rather than adding a copy.
 */
export function TaskResultDocument({
  markdown,
  source,
}: {
  markdown: string;
  source: Source;
}) {
  const t = useTranslations("App.Tasks.Detail.saveDocument");
  const format = useFormatter();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  // ponytail: lives while the row is mounted; a remount finds this Task's file again through the name conflict.
  const [savedId, setSavedId] = useState<string>();

  async function save() {
    setPending(true);
    try {
      const store = driveStoreForActiveWorkspace(
        source.workspaceOrganizationId,
      );
      const taskLink = `/tasks/${source.taskId})`;
      const link = `[${escapeMarkdownLinkLabel(source.title)}](${window.location.origin}${taskLink}`;
      // A first line that links back to the Task, so the Document says where it came from.
      const sourceLine = t("source", {
        link,
        date: format.dateTime(new Date(), { dateStyle: "medium" }),
      });
      const body = `_${sourceLine}_\n\n${markdown.trim()}\n`;
      for (let copy = 1; copy <= MAX_NAMES; copy += 1) {
        const name = taskResultDocumentName(
          source.title,
          source.identifier,
          copy,
        );
        let id: string | undefined;
        let existed = false;
        try {
          ({ resourceId: id } = await uploadDriveFile(
            new File([body], name, { type: "text/markdown" }),
            {
              ...store,
              ...(source.projectId ? { projectId: source.projectId } : {}),
            },
          ));
          void invalidateDrive(queryClient, store);
        } catch (error) {
          if (!isDriveFileUploadDuplicate(error)) throw error;
          id = await findSavedDocument(store, name, taskLink);
          // Another file holds this name: try the next one.
          if (!id) continue;
          existed = true;
        }
        if (!id) throw new Error("Document not finalized");
        setSavedId(id);
        const documentId = id;
        toast.success(t(existed ? "exists" : "saved", { name }), {
          action: {
            label: t("open"),
            onClick: () => router.push(`/documents/${documentId}`),
          },
        });
        return;
      }
      throw new Error("No free name for the document");
    } catch {
      toast.error(t("failed"));
    } finally {
      setPending(false);
    }
  }

  if (savedId)
    return (
      <Button asChild variant="ghost" size="sm">
        <Link href={`/documents/${savedId}`}>
          <FileText aria-hidden className="size-4" />
          {t("open")}
        </Link>
      </Button>
    );
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      loading={pending}
      onClick={() => void save()}
    >
      <FileText aria-hidden className="size-4" />
      {t("save")}
    </Button>
  );
}
