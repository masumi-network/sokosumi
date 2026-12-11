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
  type DriveWorkspaceStore,
  driveStoreForActiveWorkspace,
  listDriveItems,
} from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { fetchFileResource } from "@/lib/utils/file-search.client";
import { invalidateDrive } from "@/queries/drive";
import {
  demoteHeadings,
  taskResultDocumentName,
} from "./task-result-document-text";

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
 * Whether the file holding `name` was saved from this Task. Files lists the stored (sanitized) basename, and
 * only its catalog metadata carries the resource id; the Task it was saved from is recorded on the file, so an
 * edited Document still counts and notes that merely link to the Task do not. Throws when it cannot tell.
 */
async function savedFromTask(
  store: DriveWorkspaceStore,
  name: string,
  taskId: string,
): Promise<{ id: string; ours: boolean }> {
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
  if (!id) throw new Error("The file holding the name has no catalog id");
  const resource = await fetchFileResource({ store, resourceId: id });
  return { id, ours: resource.sourceTaskId === taskId };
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
      const link = `[${escapeMarkdownLinkLabel(source.title)}](${window.location.origin}/tasks/${source.taskId})`;
      // A first line that links back to the Task, so the Document says where it came from.
      const sourceLine = t("source", {
        link,
        date: format.dateTime(new Date(), { dateStyle: "medium" }),
      });
      const body = `_${sourceLine}_\n\n${demoteHeadings(markdown.trim())}\n`;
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
              sourceTaskId: source.taskId,
            },
          ));
          void invalidateDrive(queryClient, store);
        } catch (error) {
          if (!isDriveFileUploadDuplicate(error)) throw error;
          const holder = await savedFromTask(store, name, source.taskId);
          // A file not saved from this Task holds the name: try the next one.
          if (!holder.ours) continue;
          id = holder.id;
          existed = true;
        }
        if (!id) throw new Error("Document not finalized");
        setSavedId(id);
        const documentId = id;
        toast.success(
          t(existed ? "exists" : "saved", { name: name.slice(0, -3) }),
          {
            action: {
              label: t("open"),
              onClick: () => router.push(`/documents/${documentId}`),
            },
          },
        );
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
