"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FileTypeIcon } from "@/components/ui/file-icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { safeFileName, saveBlob } from "@/lib/files-archive";
import {
  combineDriveDocuments,
  combineDrivePdfs,
  DriveCombineError,
} from "@/lib/utils/file-search.client";

export interface CombineFile {
  pathname: string;
  name: string;
}

/**
 * Orders the selected files and combines them. PDFs download as one PDF and
 * nothing is saved in Files. Documents are saved as one new Document next to
 * the first, which then opens. The originals never change, and a source that
 * cannot be read combines nothing.
 */
export function DriveCombineDialog({
  kind,
  files,
  onCreated,
  onOpenChange,
  onCloseFocus,
}: {
  kind: "pdf" | "document";
  files: CombineFile[] | null;
  /** A Document was saved; the selection it came from is done with. */
  onCreated?: () => void;
  onOpenChange: (open: boolean) => void;
  /** Where focus goes on close; the dialog opens from a plain button, not a trigger. */
  onCloseFocus: () => void;
}) {
  return (
    <Dialog open={files !== null} onOpenChange={onOpenChange}>
      {files ? (
        <CombineForm
          // A new selection starts from its own order and name.
          key={files.map((file) => file.pathname).join("\n")}
          kind={kind}
          initialFiles={files}
          onCreated={onCreated}
          onDone={() => onOpenChange(false)}
          onCloseFocus={onCloseFocus}
        />
      ) : null}
    </Dialog>
  );
}

function CombineForm({
  kind,
  initialFiles,
  onCreated,
  onDone,
  onCloseFocus,
}: {
  kind: "pdf" | "document";
  initialFiles: CombineFile[];
  onCreated?: () => void;
  onDone: () => void;
  onCloseFocus: () => void;
}) {
  const t = useTranslations("App.Drive.CombinePdf");
  const tDoc = useTranslations("App.Drive.CombineDocuments");
  const router = useRouter();
  const isDoc = kind === "document";
  const [order, setOrder] = useState(initialFiles);
  const [name, setName] = useState(() =>
    isDoc ? tDoc("defaultName") : t("defaultName"),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The problem is the name: the field is marked until it changes. */
  const [nameTaken, setNameTaken] = useState(false);

  function move(index: number, by: -1 | 1, button: HTMLButtonElement) {
    const next = [...order];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    flushSync(() => setOrder(next));
    // At the first or last place this arrow turns disabled and the browser
    // drops focus; keep it on the same file's other arrow.
    if (button.disabled)
      button
        .closest("li")
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
  }

  async function combine() {
    setBusy(true);
    setProblem(null);
    if (isDoc) {
      try {
        const id = await combineDriveDocuments({
          pathnames: order.map((file) => file.pathname),
          filename: name.trim(),
        });
        onCreated?.();
        router.push(`/documents/${id}`);
        onDone();
      } catch (error) {
        setNameTaken(
          error instanceof DriveCombineError && error.kind === "name_taken",
        );
        setProblem(documentProblemText(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    const trimmed = name.trim();
    const fileName = safeFileName(
      /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`,
      "Combined.pdf",
    );
    try {
      const pdf = await combineDrivePdfs({
        pathnames: order.map((file) => file.pathname),
        filename: trimmed,
      });
      saveBlob(pdf, fileName);
      toast.success(t("downloaded", { name: fileName }));
      onDone();
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  function problemText(error: unknown): string {
    if (!(error instanceof DriveCombineError)) return t("failed");
    const file = error.fileName;
    switch (error.kind) {
      case "too_large":
        return t("tooLarge");
      case "too_complex":
        return file ? t("tooComplex", { name: file }) : t("resultTooLarge");
      case "unreadable_pdf":
        return file ? t("unreadable", { name: file }) : t("failed");
      case "mixed_data_room":
        return t("mixedRoom");
      default:
        return t("failed");
    }
  }

  function documentProblemText(error: unknown): string {
    if (!(error instanceof DriveCombineError)) return tDoc("failed");
    const file = error.fileName;
    switch (error.kind) {
      case "too_large":
        return tDoc("tooLarge");
      case "mixed_data_room":
        return t("mixedRoom");
      case "name_taken":
        return file ? tDoc("duplicate", { name: file }) : tDoc("failed");
      default:
        // A source that is gone comes back named, without a kind.
        return file && error.status === 404
          ? tDoc("unreadable", { name: file })
          : tDoc("failed");
    }
  }

  return (
    <DialogContent
      className="max-h-[92dvh] overflow-y-auto overscroll-contain sm:max-w-lg"
      // A pending download would land after the dialog closed, so it stays
      // open until the download starts or fails.
      showCloseButton={!busy}
      onEscapeKeyDown={(event) => busy && event.preventDefault()}
      onInteractOutside={(event) => busy && event.preventDefault()}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onCloseFocus();
      }}
    >
      <form
        // A grid item; min-w-0 lets long names wrap instead of widening the dialog.
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void combine();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {isDoc
              ? tDoc("title", { count: order.length })
              : t("title", { count: order.length })}
          </DialogTitle>
          <DialogDescription>
            {isDoc ? tDoc("description") : t("description")}
          </DialogDescription>
        </DialogHeader>

        <ol className="flex max-h-[45dvh] flex-col divide-y overflow-y-auto overscroll-contain rounded-lg border">
          {order.map((file, index) => (
            <li
              key={file.pathname}
              className="flex min-h-11 items-center gap-2 py-1 pr-1 pl-3"
            >
              <span className="text-muted-foreground w-5 shrink-0 text-sm tabular-nums">
                {index + 1}
              </span>
              <span aria-hidden className="size-5 shrink-0">
                <FileTypeIcon extension={isDoc ? "md" : "pdf"} />
              </span>
              <span className="line-clamp-2 min-w-0 flex-1 text-sm break-words">
                {file.name}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("moveUp", { name: file.name })}
                disabled={index === 0 || busy}
                onClick={(event) => move(index, -1, event.currentTarget)}
              >
                <ArrowUp aria-hidden className="size-4" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("moveDown", { name: file.name })}
                disabled={index === order.length - 1 || busy}
                onClick={(event) => move(index, 1, event.currentTarget)}
              >
                <ArrowDown aria-hidden className="size-4" />
              </Button>
            </li>
          ))}
        </ol>

        <div className="flex flex-col gap-2">
          <Label htmlFor="combine-name">{t("nameLabel")}</Label>
          <Input
            id="combine-name"
            value={name}
            maxLength={200}
            required
            autoComplete="off"
            aria-invalid={nameTaken || undefined}
            aria-describedby={nameTaken ? "combine-problem" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setNameTaken(false);
            }}
          />
        </div>

        {problem ? (
          <p
            id="combine-problem"
            role="alert"
            className="text-semantic-destructive text-sm"
          >
            {problem}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onDone}
          >
            {t("cancel")}
          </Button>
          <Button type="submit" loading={busy} disabled={!name.trim()}>
            {isDoc ? tDoc("create") : t("download")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
