"use client";
import type { DataTable, TableRow } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { type RefObject, useState } from "react";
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
import { dataTableService } from "@/lib/services/data-table.client";
import { createTableMutations } from "./table-mutations";
import { tableError, tableValueText } from "./table-value";

/** Core reads at most this much pasted text. */
const MAX_TEXT = 8000;

/** Reads pasted text into a draft row, shows it against the columns, and adds it as one undoable change. */
export function TableRowFromText({
  table,
  returnFocus,
  onClose,
  onDone,
}: {
  table: DataTable;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("App.Tables");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<TableRow["values"]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [mutate] = useState(createTableMutations);
  const locked = mutate.hasPending();
  const columns = table.columns.filter(
    (column) => column.type !== "last_updated",
  );
  const filled = columns.filter((column) => draft?.[column.id] != null);
  const empty = columns.filter((column) => draft?.[column.id] == null);

  async function handleRead() {
    setPending(true);
    setError("");
    try {
      setDraft(await dataTableService.rowFromText(table.id, text));
    } catch (error) {
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  async function handleAdd(values: TableRow["values"]) {
    setPending(true);
    setError("");
    try {
      await mutate("row-from-text", { insert: [{ values }] }, (body) =>
        dataTableService.batch(table.id, body),
      );
      onDone();
      onClose();
    } catch (error) {
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  const ready = draft && filled.length > 0 ? draft : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending && !locked) onClose();
      }}
    >
      <DialogContent
        className="app-scrollbar max-h-[85dvh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("rowFromText.title")}</DialogTitle>
          <DialogDescription>{t("rowFromText.description")}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void (ready ? handleAdd(ready) : handleRead());
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor="row-from-text">{t("rowFromText.text")}</Label>
            {/* Read-only, not disabled, while reading: disabling the focused field drops focus. */}
            <Textarea
              id="row-from-text"
              value={text}
              rows={6}
              maxLength={MAX_TEXT}
              readOnly={pending || locked}
              placeholder={t("rowFromText.placeholder")}
              onChange={(event) => {
                setText(event.target.value);
                setDraft(undefined);
                setError("");
              }}
            />
          </div>
          {draft && (
            <div role="status" className="grid gap-2 text-sm">
              {filled.length ? (
                <>
                  <p className="font-medium">{t("rowFromText.preview")}</p>
                  <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-1 rounded-md border p-3">
                    {filled.map((column) => (
                      <div key={column.id} className="contents">
                        <dt className="text-muted-foreground break-words">
                          {column.name}
                        </dt>
                        <dd className="break-words">
                          {column.type === "checkbox"
                            ? t(draft[column.id] ? "yes" : "no")
                            : tableValueText(draft[column.id])}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {empty.length > 0 && (
                    <p className="text-muted-foreground break-words">
                      {t("rowFromText.empty", {
                        columns: empty.map((column) => column.name).join(", "),
                      })}
                    </p>
                  )}
                </>
              ) : (
                <p>{t("rowFromText.nothing")}</p>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" loading={pending} disabled={!text.trim()}>
              {ready ? t("rowFromText.add") : t("rowFromText.read")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
