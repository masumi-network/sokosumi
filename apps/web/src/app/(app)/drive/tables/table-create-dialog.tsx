"use client";

import type { TableColumn } from "@sokosumi/core-client";
import {
  createDataTableSchema,
  parseTableCsv,
  tableInsertRowSchema,
  validateTableValues,
} from "@sokosumi/utils";
import { useQuery } from "@tanstack/react-query";
import { Plus, Table, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { type ComponentProps, useRef, useState } from "react";
import { DRIVE_HEADER_CONTROL_CLASS } from "@/app/drive/components/drive-view-layout";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAbortController } from "@/hooks/effects/use-abort-controller";
import { dataTableService } from "@/lib/services/data-table.client";
import {
  readSpreadsheet,
  type Spreadsheet,
  spreadsheetKind,
} from "@/lib/spreadsheet-file";
import { cn } from "@/lib/utils";
import { withEditableTextSize } from "@/lib/utils/editable-text-size";
import { detectColumn } from "./sheet-columns";
import {
  isNumericCsvColumn,
  sheetTableRows,
  tableImportBatches,
} from "./table-import";
import { isTableRejection } from "./table-mutations";
import { parseTableInput, tableError } from "./table-value";
import { whatsappChatRows } from "./whatsapp-chat";

export const TABLE_TYPES: TableColumn["type"][] = [
  "text",
  "long_text",
  "number",
  "date",
  "checkbox",
  "url",
  "email",
  "single_select",
  "multiple_select",
  "last_updated",
];
const CSV_LIMIT = 5_000_000;
/** A CSV's own limits, so a workbook imports as much as a CSV may: the header and 10,000 rows, 100 columns. */
const SHEET_IMPORT_LIMITS = {
  maxRows: 10_001,
  maxColumns: 100,
  keepHidden: true,
};
const SHEET_DATA_ROWS = SHEET_IMPORT_LIMITS.maxRows - 1;

/** A Files CSV's bytes, refused as soon as they pass the import limit. */
async function readCsvFile(response: Response, name: string, tooLarge: string) {
  if (Number(response.headers.get("content-length")) > CSV_LIMIT) {
    await response.body?.cancel();
    throw new Error(tooLarge);
  }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > CSV_LIMIT) {
      await reader.cancel();
      throw new Error(tooLarge);
    }
    chunks.push(value);
  }
  return new File(chunks as BlobPart[], name);
}

/** A CSV from Files, through its authorized content URL. */
async function fetchCsvFile(
  file: { url: string; name: string },
  signal: AbortSignal,
  copy: CsvFileCopy,
) {
  const response = await fetch(file.url, { signal });
  // A file, not a table or row, is what went missing.
  if (response.status === 404) throw new Error(copy.missing);
  if (!response.ok)
    throw Object.assign(new Error(response.statusText), {
      error: response.status === 403 ? "Forbidden" : "Request",
    });
  return readCsvFile(response, file.name, copy.tooLarge);
}

interface CsvFileCopy {
  tooLarge: string;
  missing: string;
}

/**
 * The file viewer's trigger, shaped like its other header buttons: icon on
 * phones, label from sm. Beside a chat attachment it is a quiet labelled
 * action instead: no border or fill until hovered, so the file stays the
 * subject. Radix passes the trigger's props and ref through.
 */
function OpenAsTableButton({
  label,
  attachment,
  ...props
}: ComponentProps<typeof Button> & { label: string; attachment?: boolean }) {
  if (attachment)
    return (
      <Button
        variant="ghost"
        className="text-muted-foreground hover:text-foreground h-10 gap-1.5 self-center px-2.5 md:h-8"
        {...props}
      >
        <Table className="size-4" aria-hidden />
        {label}
      </Button>
    );
  return (
    <Button
      variant="outline"
      size="icon"
      className="size-10 sm:w-auto sm:gap-1.5 sm:px-3 md:h-8"
      aria-label={label}
      title={label}
      {...props}
    >
      <Table className="size-3.5" aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

/**
 * The first three filled values of each CSV column, so its mapping shows what
 * it holds. Read once per file, stopping as soon as every column has three.
 */
function csvSamples(rows: string[][]) {
  const samples = rows[0].map((): string[] => []);
  let open = samples.length;
  for (let r = 1; r < rows.length && open > 0; r++)
    rows[r].forEach((cell, i) => {
      const value = cell.trim();
      if (!value || !samples[i] || samples[i].length === 3) return;
      samples[i].push(value);
      if (samples[i].length === 3) open--;
    });
  return samples;
}

/** One cancellable read of a Files CSV; `read` answers null once cancelled. */
function useCsvFileRead() {
  const active = useAbortController();
  const [reading, setReading] = useState<AbortController | null>(null);
  async function read(file: { url: string; name: string }, copy: CsvFileCopy) {
    const controller = active.start();
    setReading(controller);
    try {
      return await fetchCsvFile(file, controller.signal, copy);
    } catch (error) {
      if (controller.signal.aborted) return null;
      // The browser's own network wording is not ours and not translated.
      if (error instanceof TypeError || error instanceof DOMException)
        throw Object.assign(new Error(error.message), { error: "Request" });
      throw error;
    } finally {
      active.release(controller);
      setReading((current) => (current === controller ? null : current));
    }
  }
  return { loading: reading !== null, read, cancel: active.abort };
}

export function TableCreateDialog({
  workspaceId,
  sourceFile,
  attachment,
}: {
  workspaceId: string | null;
  /**
   * A CSV or Excel workbook already in Files or chat: the trigger reads it
   * into the import, ready to map. `kind` comes from the file's type where the
   * caller knows it: a workbook renamed without `.xlsx` is still Excel. A
   * WhatsApp chat export reads as one row per message.
   */
  sourceFile?: {
    url: string;
    name: string;
    kind?: "csv" | "xlsx" | "whatsapp";
  };
  /** The trigger sits beside a chat attachment: quiet, and labelled on phones too. */
  attachment?: boolean;
}) {
  const t = useTranslations("App.Tables");
  const format = useFormatter();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const projects = useQuery({
    queryKey: ["table-project-options", workspaceId],
    enabled: open,
    queryFn: () => dataTableService.projects(),
  });
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState("");
  const [csv, setCsv] = useState<string[][]>([]);
  const [samples, setSamples] = useState<string[][]>([]);
  const [csvName, setCsvName] = useState("");
  const sourceKind =
    sourceFile && (sourceFile.kind ?? spreadsheetKind("", sourceFile.name));
  const sizeLimit =
    sourceKind === "whatsapp" ? t("whatsappLimit") : t("csvLimit");
  /** A workbook's sheets, to choose which one becomes the Table. */
  const [sheets, setSheets] = useState<Spreadsheet[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  /** A chat's message count, when it has more than a Table import takes. */
  const [chatCut, setChatCut] = useState(0);
  const csvInput = useRef<HTMLInputElement>(null);
  const [columns, setColumns] = useState<
    Array<{
      id: string;
      name: string;
      type: TableColumn["type"];
      options: string[];
    }>
  >([]);
  /** Columns preset to Number from their values, until someone picks a type. */
  const [guessedIds, setGuessedIds] = useState<string[]>([]);
  const [blankColumnId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [attempt, setAttempt] = useState<{
    key: string;
    tableId?: string;
  } | null>(null);
  /** Rows the import maps: a CSV's, or one sheet of a workbook. */
  function mapRows(rows: string[][]) {
    if (!rows.length) throw new Error(t("sheetEmpty"));
    setCsv(rows);
    setSamples(csvSamples(rows));
    const next = rows[0].map((name, i) => {
      const values = rows.slice(1).map((row) => row[i]);
      const found = isNumericCsvColumn(name, values)
        ? { type: "number" as const, options: [] as string[] }
        : detectColumn(values);
      return { id: crypto.randomUUID(), name, ...found };
    });
    setColumns(next);
    setGuessedIds(
      next.filter((column) => column.type !== "text").map((c) => c.id),
    );
    setAttempt(null);
    setError("");
  }
  function sheetRows(sheet: Spreadsheet) {
    return sheetTableRows(sheet.rows, (number) =>
      t("untitledColumn", { number }),
    );
  }
  async function handleCsv(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size > CSV_LIMIT) throw new Error(sizeLimit);
      // Only a workbook from Files or chat, or its recovery pick, is Excel.
      if (sourceKind === "xlsx") {
        const read = await readSpreadsheet(
          "xlsx",
          await file.arrayBuffer(),
          SHEET_IMPORT_LIMITS,
        ).catch(() => {
          throw new Error(t("errors.sheet"));
        });
        // Opens on the first sheet with rows: a blank cover sheet is common.
        const first = read.findIndex((sheet) => sheetRows(sheet).length > 0);
        if (first === -1) throw new Error(t("workbookEmpty"));
        setSheets(read);
        setSheetIndex(first);
        setCsvName(file.name);
        mapRows(sheetRows(read[first]));
        return;
      }
      setSheets([]);
      if (sourceKind === "whatsapp") {
        const rows = whatsappChatRows(await file.text());
        if (!rows.length) throw new Error(t("whatsappEmpty"));
        // The latest messages are the ones a team still works from.
        const kept = rows.slice(-SHEET_DATA_ROWS);
        mapRows([
          [
            t("whatsappDate"),
            t("whatsappTime"),
            t("whatsappSender"),
            t("whatsappMessage"),
          ],
          ...kept,
        ]);
        setChatCut(rows.length > SHEET_DATA_ROWS ? rows.length : 0);
        // Dates come as YYYY-MM-DD, so the Table sorts by them; messages run long.
        setColumns((current) =>
          current.map((column, i) =>
            i === 0
              ? { ...column, type: "date" }
              : i === 3
                ? { ...column, type: "long_text" }
                : column,
          ),
        );
        // Samples read as the Table will show them: the chat's span of days,
        // and each message's own lines.
        const days = [...new Set(kept.map((row) => row[0]))];
        const spread = [
          ...new Set([days[0], days[days.length >> 1], days[days.length - 1]]),
        ];
        setSamples(([, time, sender, message]) => [
          spread.map((day) =>
            format.dateTime(new Date(day), {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "UTC",
            }),
          ),
          time,
          sender,
          message.map((text) => text.replace(/\n+/g, " / ")),
        ]);
      } else mapRows(parseTableCsv(await file.text()));
      setCsvName(file.name);
    } catch (error) {
      setError(tableError(error, t));
    }
  }
  function handleSheet(index: number) {
    setSheetIndex(index);
    try {
      mapRows(sheetRows(sheets[index]));
    } catch (error) {
      setCsv([]);
      setColumns([]);
      setError(tableError(error, t));
    }
  }
  const fileRead = useCsvFileRead();
  /** The chosen sheet's data rows (its header aside) and columns, when it passes a limit. */
  const chosen = sheets[sheetIndex];
  const sheetCut = chosen?.truncated
    ? { rows: chosen.size.rows - 1, columns: chosen.size.columns }
    : null;
  async function handleOpenChange(value: boolean) {
    if (pending) return;
    setOpen(value);
    if (!value) fileRead.cancel();
    if (!value || !sourceFile || csv.length) return;
    setError("");
    // Before the read, so a title typed while it loads is kept.
    setTitle(
      (current) => current || sourceFile.name.replace(/\.(csv|xlsx|txt)$/i, ""),
    );
    // Names the file being read, and the one that failed, as a chosen CSV is named.
    setCsvName(sourceFile.name);
    try {
      const file = await fileRead.read(sourceFile, {
        tooLarge: sizeLimit,
        missing: t("fileMissing"),
      });
      if (!file) return;
      await handleCsv(file);
    } catch (error) {
      setError(tableError(error, t));
    }
  }
  async function handleCreate() {
    setPending(true);
    setError("");
    const current = attempt ?? { key: crypto.randomUUID() };
    try {
      const definitions = columns.length
        ? columns
        : [
            {
              id: blankColumnId,
              name: t("firstColumn"),
              type: "text" as const,
              options: [],
            },
          ];
      const rows = csv.slice(1).map((row, index) => {
        try {
          const parsed = tableInsertRowSchema.parse({
            // A Last updated column fills itself, so its CSV cells are dropped.
            values: Object.fromEntries(
              definitions.flatMap((column, i) =>
                column.type === "last_updated"
                  ? []
                  : [[column.id, parseTableInput(column, row[i])]],
              ),
            ),
          });
          validateTableValues(
            definitions.map((column) => ({ ...column, description: "" })),
            parsed.values,
            parsed.evidence,
          );
          return parsed;
        } catch (error) {
          throw new Error(`${t("row")} ${index + 2}: ${tableError(error, t)}`);
        }
      });
      const payload = createDataTableSchema.parse({
        key: current.key,
        title,
        description,
        projectId: projectId || null,
        columns: definitions,
      });
      const batches = tableImportBatches(current.key, rows);
      setAttempt(current);
      const table = current.tableId
        ? { id: current.tableId }
        : await dataTableService.create(payload);
      current.tableId = table.id;
      setAttempt({ ...current });
      let imported = 0;
      for (const batch of batches) {
        await dataTableService.batch(table.id, batch);
        imported += batch.insert.length;
        setProgress(imported);
      }
      setOpen(false);
      router.push(`/tables/${table.id}`);
    } catch (error) {
      if (!current.tableId && isTableRejection(error)) setAttempt(null);
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(value) => void handleOpenChange(value)}>
      <DialogTrigger asChild>
        {sourceFile ? (
          <OpenAsTableButton
            // A chat export has no table to open: the button makes one.
            label={sourceKind === "whatsapp" ? t("create") : t("openAsTable")}
            attachment={attachment}
          />
        ) : (
          /* The Files toolbar states the house rule for this row: 32px
        controls, and the view's own create action is the solid one. */
          /* This trigger sits inside the drive header row's `@container`, so it
        takes that row's shared height rather than open-coding one: a control
        here taller than the tab strip lifts the row and moves the strip. */
          <Button
            size="sm"
            className={cn("gap-1.5", DRIVE_HEADER_CONTROL_CLASS)}
          >
            <Plus aria-hidden className="size-4" />
            {t("newTable")}
          </Button>
        )}
      </DialogTrigger>
      {/* Only the form scrolls: header and actions stay outside its
      scrollport, so the one action stays in reach and a focused field is
      never behind it. `overscroll-contain` keeps that scroll off the chat. */}
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("newTable")}</DialogTitle>
          <DialogDescription>
            {sourceFile ? (
              <>
                <span className="text-foreground font-medium break-words">
                  {csvName}
                </span>
                {columns.length > 0 && (
                  <>
                    <span> · </span>
                    {t("rowCount", { count: csv.length - 1 })}
                    <span> · </span>
                    {t("columnCount", { count: columns.length })}
                  </>
                )}
              </>
            ) : (
              t("createDescription")
            )}
          </DialogDescription>
        </DialogHeader>
        {/* The inset keeps focus rings inside the scrollport's clip. */}
        <div
          className="app-scrollbar -m-1 grid min-h-0 gap-4 overflow-y-auto overscroll-contain p-1 sm:grid-cols-2"
          // Radix wraps focus from Close back to Title with `preventScroll`,
          // and Close sits outside this scrollport, so bring a focused field
          // into view here rather than trusting the browser to.
          onFocus={(event) => event.target.scrollIntoView({ block: "nearest" })}
        >
          <div className="grid gap-2">
            <Label htmlFor="table-title">{t("title")}</Label>
            <Input
              id="table-title"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
              }}
              disabled={pending || !!attempt}
              maxLength={160}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="table-project">{t("projectOptional")}</Label>
            <select
              id="table-project"
              className={withEditableTextSize(
                "bg-background h-10 rounded-md border px-3 py-2",
              )}
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              disabled={pending || !!attempt}
            >
              <option value="">{t("noProject")}</option>
              {projects.data?.map((project) => (
                <option value={project.id} key={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="table-description">{t("description")}</Label>
            <Textarea
              id="table-description"
              rows={2}
              className="min-h-16"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              disabled={pending || !!attempt}
            />
          </div>
          {/* A CSV opened from Files or chat is already chosen: the header
          names it, so the picker and its limits only show for a new table,
          or to choose another file when that one could not be read. */}
          {(!sourceFile ||
            (sourceKind !== "whatsapp" &&
              !!error &&
              !csv.length &&
              !fileRead.loading)) && (
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="table-csv">
                {sourceKind === "xlsx" ? t("importXlsx") : t("importCsv")}
              </Label>
              {/* The native control stays the one real control: it keeps the
            label, the tab stop and the value, and only its browser-supplied,
            unlocalized chrome is replaced. The visible trigger and the
            filename are therefore presentational — otherwise the picker
            appears twice in the accessibility tree and announces "No file
            chosen" twice. `has-[:focus-visible]:ring-ring` paints the ring the
            clipped input cannot paint for itself; put the colour on
            `focus-visible:` instead and the wrapper, which is never focusable,
            never matches, so the ring falls back to `currentColor`. */}
              <div className="ring-offset-background has-[:focus-visible]:ring-ring flex w-fit max-w-full min-w-0 items-center gap-3 rounded-md has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-offset-2">
                <Button
                  type="button"
                  aria-hidden
                  tabIndex={-1}
                  size="sm"
                  variant="outline"
                  disabled={pending || fileRead.loading || !!attempt}
                  onClick={() => csvInput.current?.click()}
                >
                  <Upload aria-hidden className="size-4" />
                  {sourceKind === "xlsx" ? t("chooseXlsx") : t("chooseCsv")}
                </Button>
                <span
                  aria-hidden
                  className="text-muted-foreground min-w-0 truncate text-sm"
                >
                  {/* From a file the header names it; here it would say it twice. */}
                  {sourceFile ? null : csvName || t("noFileChosen")}
                </span>
                <span className="sr-only">
                  <Input
                    id="table-csv"
                    ref={csvInput}
                    type="file"
                    // Recovering an Excel file takes another workbook.
                    accept={sourceKind === "xlsx" ? ".xlsx" : ".csv,text/csv"}
                    disabled={pending || fileRead.loading || !!attempt}
                    onChange={(event) =>
                      void handleCsv(event.target.files?.[0])
                    }
                  />
                </span>
              </div>
              {/* On recovery the error above already says what went wrong. */}
              {!sourceFile && (
                <p className="text-muted-foreground text-sm">{t("csvLimit")}</p>
              )}
            </div>
          )}
          {sheets.length > 1 && (
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="table-sheet">{t("sheet")}</Label>
              <select
                id="table-sheet"
                className={withEditableTextSize(
                  "bg-background h-10 rounded-md border px-3 py-2",
                )}
                value={sheetIndex}
                onChange={(event) => handleSheet(Number(event.target.value))}
                disabled={pending || !!attempt}
              >
                {sheets.map((sheet, index) => (
                  // Excel keeps sheet names unique within a workbook.
                  <option value={index} key={sheet.name}>
                    {sheet.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {/* Said before Create, never found later: each limit the sheet
          passes, with the sheet's own count, so the cut is plain. */}
          {sheetCut && columns.length > 0 && (
            <Alert className="sm:col-span-2">
              <AlertDescription>
                {sheetCut.rows > SHEET_DATA_ROWS && (
                  <p>
                    {t("sheetCutRows", {
                      count: sheetCut.rows,
                      limit: SHEET_DATA_ROWS,
                    })}
                  </p>
                )}
                {sheetCut.columns > SHEET_IMPORT_LIMITS.maxColumns && (
                  <p>
                    {t("sheetCutColumns", {
                      count: sheetCut.columns,
                      limit: SHEET_IMPORT_LIMITS.maxColumns,
                    })}
                  </p>
                )}
              </AlertDescription>
            </Alert>
          )}
          {chatCut > 0 && columns.length > 0 && (
            <Alert className="sm:col-span-2">
              <AlertDescription>
                {t("whatsappCut", { count: chatCut, limit: SHEET_DATA_ROWS })}
              </AlertDescription>
            </Alert>
          )}
          {columns.length > 0 && (
            // One row per column: its name and type, then a few of its
            // values, so the mapping and the preview read as one list.
            <section aria-labelledby="table-columns" className="sm:col-span-2">
              <h3 id="table-columns" className="text-sm font-medium">
                {t("columns")}
              </h3>
              <ul className="divide-border divide-y">
                {columns.map((column, index) => {
                  return (
                    <li
                      key={column.id}
                      className="grid grid-cols-2 gap-x-2 gap-y-1.5 py-3"
                    >
                      <Input
                        aria-label={t("columnName")}
                        value={column.name}
                        disabled={pending || !!attempt}
                        onChange={(event) =>
                          setColumns(
                            columns.map((item, i) =>
                              i === index
                                ? { ...item, name: event.target.value }
                                : item,
                            ),
                          )
                        }
                      />
                      <select
                        className={withEditableTextSize(
                          "bg-background h-10 rounded-md border px-3 py-2",
                        )}
                        aria-label={t("type")}
                        aria-describedby={
                          guessedIds.includes(column.id)
                            ? `${column.id}-guess`
                            : undefined
                        }
                        value={column.type}
                        disabled={pending || !!attempt}
                        onChange={(event) => {
                          setGuessedIds(
                            guessedIds.filter((id) => id !== column.id),
                          );
                          setColumns(
                            columns.map((item, i) =>
                              i === index
                                ? {
                                    ...item,
                                    type: event.target
                                      .value as TableColumn["type"],
                                  }
                                : item,
                            ),
                          );
                        }}
                      >
                        {TABLE_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {t(`types.${type}`)}
                          </option>
                        ))}
                      </select>
                      {column.type.includes("select") && (
                        // Hangs under the type that asked for it, so the
                        // pair still reads as one mapping row.
                        <Input
                          className="col-start-2"
                          disabled={pending || !!attempt}
                          aria-label={t("optionsFor", { column: column.name })}
                          placeholder={t("options")}
                          onChange={(event) =>
                            setColumns(
                              columns.map((item, i) =>
                                i === index
                                  ? {
                                      ...item,
                                      options: event.target.value
                                        .split(";")
                                        .map((value) => value.trim())
                                        .filter(Boolean),
                                    }
                                  : item,
                              ),
                            )
                          }
                        />
                      )}
                      {samples[index]?.length > 0 && (
                        <p
                          className={cn(
                            "text-muted-foreground col-span-2 truncate text-xs",
                            column.type === "number" && "tabular-nums",
                          )}
                        >
                          <span className="sr-only">{t("examples")}: </span>
                          <span>{samples[index].join(" · ")}</span>
                        </p>
                      )}
                      {guessedIds.includes(column.id) && (
                        <p
                          id={`${column.id}-guess`}
                          className="text-muted-foreground col-span-2 text-xs"
                        >
                          {t("numberGuess")}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {error && (
            <Alert variant="destructive" className="sm:col-span-2">
              <AlertDescription>
                <span className="min-w-0 break-words">{error}</span>
              </AlertDescription>
            </Alert>
          )}
          <p
            role="status"
            className="text-muted-foreground text-sm sm:col-span-2"
          >
            {pending && csv.length
              ? t("importProgress", { count: progress })
              : fileRead.loading
                ? t("loadingFile")
                : null}
          </p>
        </div>
        {/* An inset rule, like the column dividers: the dialog's padding is
        not the app gutter, so a bleed here would break the full-bleed rule. */}
        <DialogFooter className="border-t pt-4">
          {attempt?.tableId && (
            <Button
              variant="outline"
              onClick={() => router.push(`/tables/${attempt.tableId}`)}
            >
              {t("openTable")}
            </Button>
          )}
          <Button
            variant="primary"
            loading={pending}
            // From Files the CSV is the point: no blank Table if it did not load.
            disabled={fileRead.loading || (!!sourceFile && csv.length === 0)}
            onClick={() => void handleCreate()}
          >
            {attempt?.tableId ? t("retry") : t("create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
