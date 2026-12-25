"use client";

import { type MailboxFilesProblem, mailboxFilesProblem } from "@sokosumi/utils";
import { Paperclip, X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
  FileUpload,
  FileUploadDropzone,
  FileUploadItem,
  FileUploadItemDelete,
  FileUploadItemMetadata,
  FileUploadList,
  FileUploadTrigger,
} from "@/components/ui/file-upload";
import { KeptFiles } from "./saved-draft.client";

/** The files a person adds to one email. */
export function useEmailFiles() {
  const [files, setFiles] = useState<File[]>([]);
  const [problem, setProblem] = useState<
    MailboxFilesProblem | "unreadable" | null
  >(null);

  return {
    files,
    problem,
    /** Takes all of a pick or nothing of it. */
    change(next: File[]) {
      const reason = mailboxFilesProblem(next);
      setProblem(reason);
      // A new list either way: the upload field already holds the refused pick.
      setFiles(reason ? [...files] : next);
    },
    clear() {
      setFiles([]);
      setProblem(null);
    },
    /**
     * Copies to send, kept so that a repeat carries the same bytes even when a
     * file has changed on disk. Null when one can no longer be read.
     */
    async read(): Promise<File[] | null> {
      setProblem(null);
      try {
        const copies = await Promise.all(
          files.map(
            async (file) =>
              new File([await file.arrayBuffer()], file.name, {
                type: file.type,
              }),
          ),
        );
        setFiles(copies);
        return copies;
      } catch {
        setProblem("unreadable");
        return null;
      }
    },
  };
}

/** Keeps the upload field away from text, which it would swallow. */
function leaveText(event: ClipboardEvent | DragEvent) {
  const data =
    "clipboardData" in event ? event.clipboardData : event.dataTransfer;
  const types = Array.from(data?.types ?? []);
  // Spreadsheets and word processors add a picture of the copied text.
  const isText = types.includes("text/plain") && types.includes("text/html");
  if (isText || !types.includes("Files")) event.stopPropagation();
}

/**
 * The fields of an email form, which also take dropped and pasted files, then
 * the files and the buttons.
 */
export function EmailFilesField({
  attached,
  canAttach,
  isLocked,
  size,
  kept,
  send,
  cancel,
  children,
}: {
  attached: ReturnType<typeof useEmailFiles>;
  /** Unset by a Core deployed before this page, which takes no files. */
  canAttach: boolean | undefined;
  isLocked: boolean;
  size?: ComponentProps<typeof Button>["size"];
  /** The files a saved draft came with. Others can only be added without them. */
  kept?: ComponentProps<typeof KeptFiles>;
  send: ReactNode;
  cancel: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("App.Mailboxes.Files");
  const attachRef = useRef<HTMLButtonElement>(null);
  const keptFiles = kept?.files.length ? (
    <KeptFiles {...kept} onRemove={isLocked ? undefined : kept.onRemove} />
  ) : null;
  if (!canAttach)
    return (
      <>
        {children}
        {keptFiles}
        <div className="flex flex-wrap gap-2">
          {send}
          {cancel}
        </div>
      </>
    );

  const { files, problem, change } = attached;
  return (
    <FileUpload
      value={files}
      onValueChange={change}
      multiple
      disabled={isLocked || keptFiles !== null}
      label={t("attach")}
    >
      <FileUploadDropzone
        noClick
        // The fields inside take the focus.
        tabIndex={-1}
        // It would disable everything inside for screen readers.
        aria-disabled={undefined}
        // Locked, the fields and buttons inside still work.
        className="w-full items-stretch justify-start rounded-md border-0 p-0 select-auto hover:bg-transparent data-disabled:pointer-events-auto data-dragging:bg-card-background"
      >
        <div
          className="flex flex-col gap-4"
          onPaste={leaveText}
          onDragEnter={leaveText}
          onDragOver={leaveText}
          onDrop={leaveText}
        >
          {children}
          {keptFiles}
          <FileUploadList aria-label={t("list")}>
            {files.map((file, index) => (
              // Two files may share a name, and the list never reorders.
              <FileUploadItem
                key={`${index}-${file.name}`}
                value={file}
                className="py-1.5"
              >
                <FileUploadItemMetadata size="sm" />
                {isLocked ? null : (
                  <FileUploadItemDelete asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-10 md:size-8"
                      aria-label={t("remove", { name: file.name })}
                      // This button goes with its file.
                      onClick={() => attachRef.current?.focus()}
                    >
                      <X />
                    </Button>
                  </FileUploadItemDelete>
                )}
              </FileUploadItem>
            ))}
          </FileUploadList>
          {problem ? (
            <p role="alert" className="text-destructive text-sm">
              {t(problem)}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {send}
            <FileUploadTrigger asChild>
              <Button ref={attachRef} type="button" variant="ghost" size={size}>
                <Paperclip aria-hidden />
                {t("attach")}
              </Button>
            </FileUploadTrigger>
            {cancel}
          </div>
        </div>
      </FileUploadDropzone>
    </FileUpload>
  );
}
