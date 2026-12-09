"use client";

import { getExtensionFromUrl } from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type DragEvent, useId, useRef, useState } from "react";
import {
  contentUrl,
  effectiveType,
} from "@/app/drive/components/drive-file-preview";
import { DriveFileViewer } from "@/app/drive/components/drive-file-viewer";
import { TableCreateDialog } from "@/app/drive/tables/table-create-dialog";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/ui/file-icon";
import { spreadsheetKind } from "@/lib/spreadsheet-file";
import { cn } from "@/lib/utils";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import {
  isDriveFileUploadDuplicate,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";
import { invalidateDrive } from "@/queries/drive";
import { homeFileKind } from "./home-file-kind";

interface DroppedFile {
  name: string;
  mimeType: string | null;
  sizeBytes: number;
  pathname: string;
  /** Missing when Core could not catalog the upload yet. */
  resourceId: string | null;
}

/**
 * Home's way in for someone's own files: drop or pick one, it is saved at the
 * top of Files, and the card says what Sokosumi can do with that kind of file,
 * with the action that does it. The actions are the ones Files already has.
 */
export function HomeFileDrop({
  organizationId,
}: {
  organizationId: string | null;
}) {
  const t = useTranslations("App.Chat.Landing.FileDrop");
  const queryClient = useQueryClient();
  const headingId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<DroppedFile | null>(null);

  async function bring(picked: File | undefined) {
    if (!picked || uploading) return;
    const store = driveStoreForActiveWorkspace(organizationId);
    setUploading(true);
    setError(null);
    try {
      const result = await uploadDriveFile(picked, store);
      void invalidateDrive(queryClient, store);
      setFile({
        name: picked.name,
        mimeType: picked.type || null,
        sizeBytes: picked.size,
        pathname: result.pathname,
        resourceId: result.resourceId ?? null,
      });
    } catch (err) {
      setError(isDriveFileUploadDuplicate(err) ? t("duplicate") : t("failed"));
    } finally {
      setUploading(false);
    }
  }

  function handleDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void bring(event.dataTransfer.files[0]);
  }

  return (
    <section aria-labelledby={headingId} data-testid="home-file-drop">
      <h2
        id={headingId}
        className="text-foreground px-3 pb-2 text-sm font-medium"
      >
        {t("title")}
      </h2>
      {file ? (
        <SavedFile
          file={file}
          organizationId={organizationId}
          onAnother={() => setFile(null)}
        />
      ) : (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={cn(
            "border-border flex flex-col items-start gap-3 rounded-lg border border-dashed p-4 transition-colors sm:flex-row sm:items-center",
            dragging && "bg-muted",
          )}
        >
          <p className="text-muted-foreground min-w-0 flex-1 text-sm text-pretty">
            {t("hint")}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            loading={uploading}
            onClick={() => input.current?.click()}
          >
            <Upload aria-hidden className="size-4" />
            {t("choose")}
          </Button>
          <input
            ref={input}
            type="file"
            hidden
            onChange={(event) => {
              void bring(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
      )}
      <p role="status" className={cn("px-3 pt-2 text-sm", !error && "sr-only")}>
        {error ?? (file ? t("savedNamed", { name: file.name }) : "")}
      </p>
    </section>
  );
}

/** The saved file, what Sokosumi can do with it, and the action that does. */
function SavedFile({
  file,
  organizationId,
  onAnother,
}: {
  file: DroppedFile;
  organizationId: string | null;
  onAnother: () => void;
}) {
  const t = useTranslations("App.Chat.Landing.FileDrop");
  const tDocuments = useTranslations("App.Documents");
  const [viewing, setViewing] = useState(false);
  const store = driveStoreForActiveWorkspace(organizationId);
  const kind = homeFileKind(file.name, file.mimeType);
  const sheet = spreadsheetKind(
    effectiveType(file.mimeType, file.name),
    file.name,
  );
  const { resourceId } = file;

  function action() {
    if (!resourceId) return null;
    if (sheet) {
      return (
        <TableCreateDialog
          workspaceId={organizationId}
          sourceFile={{
            url: contentUrl({ resourceId, store }),
            name: file.name,
            kind: sheet,
          }}
        />
      );
    }
    if (kind === "document") {
      return (
        <Button asChild variant="primary" size="sm">
          <Link href={`/documents/${resourceId}`}>
            {tDocuments("openAsDocument")}
          </Link>
        </Button>
      );
    }
    return (
      <Button variant="primary" size="sm" onClick={() => setViewing(true)}>
        {t("open")}
      </Button>
    );
  }

  return (
    <div className="border-border flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="size-8 shrink-0">
          <FileTypeIcon extension={getExtensionFromUrl(file.name) ?? ""} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-foreground truncate text-sm font-medium">
            {file.name}
          </span>
          <span className="text-muted-foreground text-sm">{t("saved")}</span>
        </span>
      </div>
      <p className="text-sm text-pretty">{t(`can.${kind}`)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {action()}
        <Button asChild variant="outline" size="sm">
          <Link href="/drive?view=workspace">{t("showInFiles")}</Link>
        </Button>
        <Button variant="ghost" size="sm" onClick={onAnother}>
          {t("another")}
        </Button>
      </div>
      {viewing && resourceId ? (
        <DriveFileViewer
          file={{
            id: resourceId,
            displayName: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            pathname: file.pathname,
          }}
          store={store}
          onClose={() => setViewing(false)}
        />
      ) : null}
    </div>
  );
}
