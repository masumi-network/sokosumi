"use client";

import { getExtensionFromUrl } from "@sokosumi/utils";
import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type DragEvent, type Ref, useId, useRef, useState } from "react";
import {
  contentUrl,
  effectiveType,
} from "@/app/drive/components/drive-file-preview";
import { DriveFileViewer } from "@/app/drive/components/drive-file-viewer";
import { DriveMakeTranscript } from "@/app/drive/components/drive-make-transcript";
import { TableCreateDialog } from "@/app/drive/tables/table-create-dialog";
import { Button } from "@/components/ui/button";
import { FileTypeIcon } from "@/components/ui/file-icon";
import { useFocusWhen } from "@/hooks/effects/use-focus-when";
import { spreadsheetKind } from "@/lib/spreadsheet-file";
import { cn } from "@/lib/utils";
import {
  type DriveWorkspaceStore,
  driveStoreForActiveWorkspace,
  listDriveItems,
} from "@/lib/utils/drive-file-list.client";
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
  /** Missing while Core has not cataloged the upload yet. */
  resourceId: string | null;
}

/**
 * The upload's catalog id from the Files list, for when finalizing it did not
 * answer with one: indexing adopts the file on the next read.
 */
async function findResourceId(
  store: DriveWorkspaceStore,
  name: string,
  pathname: string,
): Promise<string | null> {
  const items = await listDriveItems({
    ...store,
    q: name,
    includeCatalogMetadata: true,
  }).catch(() => []);
  const match = items.find(
    (item) => item.type === "file" && item.pathname === pathname,
  );
  return match?.type === "file" ? (match.resourceId ?? null) : null;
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
  const chooseRef = useRef<HTMLButtonElement>(null);
  const savedRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<DroppedFile | null>(null);
  // The control that replaced the focused one, so keyboard focus follows.
  const [focus, setFocus] = useState<"saved" | "choose" | null>(null);
  const store = driveStoreForActiveWorkspace(organizationId);
  // Again when Check again finds the file: its focused button is replaced.
  useFocusWhen(savedRef, focus === "saved", { resetKey: file?.resourceId });
  useFocusWhen(chooseRef, focus === "choose");

  async function bring(picked: File | undefined) {
    if (!picked || uploading) return;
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
        resourceId:
          result.resourceId ??
          (await findResourceId(store, picked.name, result.pathname)),
      });
      setFocus("saved");
    } catch (err) {
      setError(isDriveFileUploadDuplicate(err) ? t("duplicate") : t("failed"));
    } finally {
      setUploading(false);
    }
  }

  async function checkAgain(saved: DroppedFile) {
    const resourceId = await findResourceId(store, saved.name, saved.pathname);
    // Only onto the same card: it may have been dismissed or replaced since.
    if (resourceId)
      setFile((current) =>
        current === saved ? { ...saved, resourceId } : current,
      );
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
        className="text-muted-foreground px-4 pb-2 text-xs font-medium"
      >
        {t("title")}
      </h2>
      {file ? (
        <SavedFile
          ref={savedRef}
          file={file}
          store={store}
          organizationId={organizationId}
          onCheckAgain={() => checkAgain(file)}
          onAnother={() => {
            setFile(null);
            setFocus("choose");
          }}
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
            "border-border bg-background flex flex-col items-start gap-3 rounded-lg border border-dashed p-4 transition-colors sm:flex-row sm:items-center",
            dragging && "bg-muted",
          )}
        >
          <p className="text-muted-foreground min-w-0 flex-1 text-sm text-pretty">
            {t("hint")}
          </p>
          <Button
            ref={chooseRef}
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
      <p role="status" className={cn("px-4 pt-2 text-sm", !error && "sr-only")}>
        {error ?? (file ? t("savedNamed", { name: file.name }) : "")}
      </p>
    </section>
  );
}

/** The saved file, what Sokosumi can do with it, and the action that does. */
function SavedFile({
  ref,
  file,
  store,
  organizationId,
  onCheckAgain,
  onAnother,
}: {
  ref: Ref<HTMLDivElement>;
  file: DroppedFile;
  store: DriveWorkspaceStore;
  organizationId: string | null;
  onCheckAgain: () => Promise<void>;
  onAnother: () => void;
}) {
  const t = useTranslations("App.Chat.Landing.FileDrop");
  const tDocuments = useTranslations("App.Documents");
  const [viewing, setViewing] = useState(false);
  const [checking, setChecking] = useState(false);
  const kind = homeFileKind(file.name, file.mimeType);
  const sheet = spreadsheetKind(
    effectiveType(file.mimeType, file.name),
    file.name,
  );
  const { resourceId } = file;

  function action() {
    // Transcribe reads the stored path and shows its own panel below.
    if (kind === "recording") return null;
    if (!resourceId) {
      return (
        <Button
          variant="outline"
          size="sm"
          loading={checking}
          onClick={async () => {
            setChecking(true);
            await onCheckAgain();
            setChecking(false);
          }}
        >
          {t("checkAgain")}
        </Button>
      );
    }
    if (sheet) {
      return (
        <TableCreateDialog
          // Labelled on phones too: it is the card's main action.
          labelled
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
    <div
      ref={ref}
      tabIndex={-1}
      data-testid="home-file-saved"
      aria-label={t("savedNamed", { name: file.name })}
      className="border-border bg-background focus-visible:ring-ring flex flex-col gap-3 rounded-lg border p-4 outline-none focus-visible:ring-2"
    >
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
      {/* A recording's Transcript panel says what Transcribe does itself. */}
      {kind === "recording" ? (
        <DriveMakeTranscript
          pathname={file.pathname}
          name={file.name}
          mimeType={file.mimeType}
          sizeBytes={file.sizeBytes}
          store={store}
        />
      ) : (
        <p className="text-sm text-pretty">
          {resourceId ? t(`can.${kind}`) : t("indexing")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {action()}
        <Button asChild variant="outline" size="sm">
          <Link
            href={
              resourceId
                ? `/drive/files/${resourceId}`
                : "/drive?view=workspace"
            }
          >
            {t("showInFiles")}
          </Link>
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
