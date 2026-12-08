"use client";

import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth/auth.client";
import {
  driveStoreForActiveWorkspace,
  listDriveItems,
} from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { invalidateDrive } from "@/queries/drive";
import { taskResultDocumentName } from "./task-result-document-name";

/** The Task a saved Document comes from: its name titles the file, and the file joins its project. */
type Source = {
  taskId: string;
  title: string;
  identifier: string | null;
  projectId: string | null;
};

/**
 * Saves a Task's result as an editable Markdown Document in Files, in the workspace root and tagged with the
 * Task's project. Saving again finds the Document already there and opens it rather than adding a copy.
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
  // ponytail: lives while the row is mounted; a remount finds the file again through the name conflict.
  const [savedId, setSavedId] = useState<string>();

  async function save() {
    setPending(true);
    const name = taskResultDocumentName(source.title, source.identifier);
    try {
      const { data } = await authClient.getSession();
      if (!data) throw new Error("No active session");
      const store = driveStoreForActiveWorkspace(
        data.session.activeOrganizationId ?? null,
      );
      const link = `[${source.title.replace(/[[\]]/g, "\\$&")}](${window.location.origin}/tasks/${source.taskId})`;
      // A first line that links back to the Task, so the Document says where it came from.
      const sourceLine = t("source", {
        link,
        date: format.dateTime(new Date(), { dateStyle: "medium" }),
      });
      const body = `_${sourceLine}_\n\n${markdown.trim()}\n`;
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
        const items = await listDriveItems({ ...store, q: name.slice(0, -3) });
        id = items.flatMap((item) =>
          item.type === "file" && item.name === name ? [item.resourceId] : [],
        )[0];
        existed = true;
      }
      if (!id) throw new Error("Document not found after save");
      setSavedId(id);
      const documentId = id;
      toast.success(t(existed ? "exists" : "saved", { name }), {
        action: {
          label: t("open"),
          onClick: () => router.push(`/documents/${documentId}`),
        },
      });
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
