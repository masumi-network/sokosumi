"use client";
import type { DataTable, TableRow } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { type RefObject, useRef, useState } from "react";
import Markdown from "@/components/markdown";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/auth/auth.client";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";
import { withEditableTextSize } from "@/lib/utils/editable-text-size";
import { invalidateDrive } from "@/queries/drive";
import {
  defaultTemplate,
  documentNames,
  fillTemplate,
  unknownPlaceholders,
} from "./table-merge";
import { tableValueText } from "./table-value";

/** One run makes at most one page of documents: the editor's page size. */
export const MERGE_LIMIT = 50;

type Run = { done: number; failed: string[]; folder?: string };

/**
 * One Markdown document per row from a template with `{{Column}}`
 * placeholders, saved into a new Files folder. Nothing is written before
 * Make documents; each file then downloads as PDF or Word from Files.
 */
export function TableMergeDialog({
  table,
  rows,
  returnFocus,
  onClose,
}: {
  table: DataTable;
  /** The rows to merge, or null when more than {@link MERGE_LIMIT} would. */
  rows: TableRow[] | null;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const t = useTranslations("App.Tables.merge");
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const columns = table.columns.filter((c) => c.type !== "last_updated");
  const [template, setTemplate] = useState(() => defaultTemplate(columns));
  const [nameColumnId, setNameColumnId] = useState(columns[0]?.id ?? "");
  const [run, setRun] = useState<Run>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const pending = !!run && !run.folder;
  const unknown = unknownPlaceholders(template, columns);

  function insert(name: string) {
    const field = editor.current;
    const at = field?.selectionStart ?? template.length;
    const end = field?.selectionEnd ?? at;
    const token = `{{${name}}}`;
    setTemplate(template.slice(0, at) + token + template.slice(end));
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(at + token.length, at + token.length);
    });
  }

  async function handleMake(list: TableRow[]) {
    // sv-SE formats local time as YYYY-MM-DD HH:MM; colons are not for names.
    const stamp = new Date().toLocaleString("sv-SE").slice(0, 16);
    const folder = `${table.title.replace(/[/\\]/g, "-")} ${t("folder")} ${stamp.replace(":", ".")}`;
    const names = documentNames(
      list.map((row) => tableValueText(row.values[nameColumnId] ?? null)),
      t("fallbackName"),
    );
    const store = driveStoreForActiveWorkspace(
      session?.session.activeOrganizationId ?? null,
    );
    const failed: string[] = [];
    setRun({ done: 0, failed });
    // ponytail: one upload at a time; 50 small files is seconds, parallel if limits grow.
    for (const [index, row] of list.entries()) {
      const text = fillTemplate(template, columns, row.values);
      const file = new File([text], names[index], { type: "text/markdown" });
      try {
        await uploadDriveFile(file, { ...store, folder });
      } catch {
        failed.push(names[index]);
      }
      setRun({ done: index + 1, failed });
    }
    void invalidateDrive(queryClient, store);
    setRun({ done: list.length, failed, folder });
  }

  const first = rows?.[0];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {rows === null
              ? t("tooMany", { limit: MERGE_LIMIT })
              : t("description", { count: rows.length })}
          </DialogDescription>
        </DialogHeader>
        {rows !== null && rows.length > 0 && !run?.folder && (
          <form
            className="grid min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleMake(rows);
            }}
          >
            <fieldset disabled={pending} className="grid min-w-0 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="merge-template">{t("template")}</Label>
                <Textarea
                  id="merge-template"
                  ref={editor}
                  rows={7}
                  value={template}
                  aria-describedby="merge-template-hint"
                  className="font-mono"
                  onChange={(event) => setTemplate(event.target.value)}
                />
                <p
                  id="merge-template-hint"
                  className="text-muted-foreground text-sm"
                >
                  {t("hint", { token: "{{Column}}" })}
                </p>
                <div
                  role="group"
                  aria-label={t("insert")}
                  className="flex flex-wrap gap-2"
                >
                  {columns.map((column) => (
                    <Button
                      key={column.id}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-10 md:min-h-8"
                      onClick={() => insert(column.name)}
                    >
                      {`{{${column.name}}}`}
                    </Button>
                  ))}
                </div>
                {unknown.length > 0 && (
                  <p role="alert" className="text-destructive text-sm">
                    {t("unknown", { names: unknown.join(", ") })}
                  </p>
                )}
              </div>
              <div className="grid gap-2">
                <Label htmlFor="merge-name">{t("nameFrom")}</Label>
                <select
                  id="merge-name"
                  className={withEditableTextSize(
                    "bg-background h-10 rounded-md border px-3 py-2",
                  )}
                  value={nameColumnId}
                  onChange={(event) => setNameColumnId(event.target.value)}
                >
                  {columns.map((column) => (
                    <option key={column.id} value={column.id}>
                      {column.name}
                    </option>
                  ))}
                </select>
              </div>
            </fieldset>
            {first && (
              <section aria-labelledby="merge-preview" className="grid gap-2">
                <h3 id="merge-preview" className="text-sm font-medium">
                  {t("preview")}
                </h3>
                <div className="bg-card-background max-h-56 overflow-y-auto rounded-md border px-4 py-2">
                  <Markdown>
                    {fillTemplate(template, columns, first.values)}
                  </Markdown>
                </div>
              </section>
            )}
            <p
              role="status"
              aria-live="polite"
              className="text-sm empty:hidden"
            >
              {run && t("progress", { done: run.done, total: rows.length })}
            </p>
            <DialogFooter>
              <Button
                type="submit"
                loading={pending}
                disabled={!template.trim() || unknown.length > 0}
              >
                {t("make", { count: rows.length })}
              </Button>
            </DialogFooter>
          </form>
        )}
        {run?.folder && (
          <div className="grid gap-4">
            <p role="status" className="text-sm">
              {t("done", { count: run.done - run.failed.length })}
            </p>
            {run.failed.length > 0 && (
              <p role="alert" className="text-destructive text-sm">
                {t("failed", { names: run.failed.join(", ") })}
              </p>
            )}
            <DialogFooter>
              <Button asChild>
                <Link
                  href={`/drive?view=workspace&folder=${encodeURIComponent(run.folder)}`}
                >
                  {t("openFolder")}
                </Link>
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
