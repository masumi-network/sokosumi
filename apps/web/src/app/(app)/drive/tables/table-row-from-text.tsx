"use client";
import type { DataTable, TableColumn, TableRow } from "@sokosumi/core-client";
import { CircleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type RefObject, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { dataTableService } from "@/lib/services/data-table.client";
import { withEditableTextSize } from "@/lib/utils/editable-text-size";
import { createTableMutations } from "./table-mutations";
import {
  localeNumberText,
  parseLocaleNumber,
  parseTableInput,
  tableError,
} from "./table-value";

/** Core reads at most this much pasted text. */
const MAX_TEXT = 8000;

type Column = Pick<TableColumn, "id" | "name" | "type" | "options">;
type Value = TableRow["values"][string];
/** What a field holds while the person edits it: text, a tick, or picked options. */
type Field = string | boolean | string[];

function toField(
  column: Column,
  value: Value | undefined,
  locale: string,
): Field {
  if (column.type === "checkbox") return value === true;
  if (column.type === "multiple_select")
    return Array.isArray(value) ? value : [];
  if (typeof value === "number") return localeNumberText(value, locale);
  return value == null ? "" : String(value);
}

function fieldId(column: Column) {
  return `row-from-text-${column.id}`;
}

/** Reads pasted text into a draft row, lets the person correct every field, and adds it as one undoable change. */
export function TableRowFromText({
  table,
  open,
  returnFocus,
  onChanged,
  onClose,
  onDone,
}: {
  table: DataTable;
  /** Stays mounted while closed, so a save that may have landed keeps its key. */
  open: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  /** A save may have landed without an answer: reload the Table. */
  onChanged: () => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations("App.Tables");
  const locale = useLocale();
  const [text, setText] = useState("");
  const [fields, setFields] = useState<Record<string, Field>>();
  const [invalid, setInvalid] = useState<Record<string, string>>({});
  const [filled, setFilled] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [mutate] = useState(createTableMutations);
  // An add that failed without a clear answer keeps its input until retried.
  const locked = mutate.hasPending();
  const columns = table.columns.filter(
    (column) => column.type !== "last_updated",
  );

  async function handleRead() {
    setPending(true);
    setError("");
    try {
      const draft = await dataTableService.rowFromText(table.id, text);
      setFilled(columns.filter((column) => draft[column.id] != null).length);
      setInvalid({});
      setFields(
        Object.fromEntries(
          columns.map((column) => [
            column.id,
            toField(column, draft[column.id], locale),
          ]),
        ),
      );
    } catch (error) {
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }

  function rowValues(current: Record<string, Field>) {
    const values: TableRow["values"] = {};
    const problems: Record<string, string> = {};
    for (const column of columns) {
      const field = current[column.id];
      if (field === true) values[column.id] = true;
      else if (Array.isArray(field) && field.length) values[column.id] = field;
      else if (typeof field === "string")
        try {
          const value = parseTableInput(
            column,
            column.type === "number" ? parseLocaleNumber(field, locale) : field,
          );
          if (value != null) values[column.id] = value;
        } catch (problem) {
          problems[column.id] = tableError(problem, t);
        }
    }
    return { values, problems };
  }

  async function handleAdd(current: Record<string, Field>) {
    const { values, problems } = rowValues(current);
    setInvalid(problems);
    const first = columns.find((column) => problems[column.id]);
    if (first) {
      document.getElementById(fieldId(first))?.focus();
      return;
    }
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

  function reset() {
    setText("");
    setFields(undefined);
    setInvalid({});
    setError("");
  }

  function edit(column: Column, field: Field) {
    setFields((current) => current && { ...current, [column.id]: field });
    setInvalid(({ [column.id]: _, ...rest }) => rest);
  }

  const ready = fields && filled > 0 ? fields : undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || pending) return;
        // Kept for Retry with the same key; the reload shows if it landed.
        if (locked) onChanged();
        onClose();
      }}
    >
      <DialogContent
        showCloseButton={!pending}
        // Top-anchored, so the header and text stay put when the draft appears.
        className="app-scrollbar top-[8dvh] max-h-[84dvh] translate-y-0 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          // After the close animation, so the form never empties in view.
          if (!mutate.hasPending()) reset();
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
          noValidate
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
              rows={4}
              maxLength={MAX_TEXT}
              readOnly={pending || locked}
              placeholder={t("rowFromText.placeholder")}
              onChange={(event) => {
                setText(event.target.value);
                setFields(undefined);
                setError("");
              }}
            />
          </div>
          {fields && (
            <p role="status" className="text-sm">
              {filled
                ? t("rowFromText.filled", {
                    count: filled,
                    total: columns.length,
                  })
                : t("rowFromText.nothing")}
            </p>
          )}
          {ready && (
            <div className="grid gap-3 rounded-md border p-3">
              {columns.map((column) => (
                <RowField
                  key={column.id}
                  column={column}
                  field={ready[column.id]}
                  problem={invalid[column.id]}
                  readOnly={pending || locked}
                  placeholder={
                    ready[column.id] === ""
                      ? t("rowFromText.notFound")
                      : undefined
                  }
                  onChange={(field) => edit(column, field)}
                />
              ))}
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          {/* Stays in view on a phone while the fields scroll. */}
          <DialogFooter className="bg-background sticky -bottom-6 -mx-6 -mb-6 px-6 pt-3 pb-6">
            <Button type="submit" loading={pending} disabled={!text.trim()}>
              {ready
                ? t(locked && error ? "retry" : "rowFromText.add")
                : t("rowFromText.read")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const INPUT_TYPES: Record<string, string> = {
  date: "date",
  email: "email",
  url: "url",
};

interface FieldProps {
  column: Column;
  field: Field;
  problem?: string;
  readOnly: boolean;
  placeholder?: string;
  onChange: (field: Field) => void;
}

function FieldError({ id, problem }: { id: string; problem?: string }) {
  return problem ? (
    <p
      id={`${id}-error`}
      className="text-destructive flex items-start gap-1.5 text-sm font-medium"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      {problem}
    </p>
  ) : null;
}

/** One column of the draft row, edited with the control its type needs. */
function RowField(props: FieldProps) {
  if (props.column.type === "checkbox") return <CheckboxField {...props} />;
  if (props.column.type === "multiple_select")
    return <OptionsField {...props} />;
  return <TextField {...props} />;
}

function CheckboxField({
  column,
  field,
  problem,
  readOnly,
  onChange,
}: FieldProps) {
  const id = fieldId(column);
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={field === true}
          disabled={readOnly}
          onCheckedChange={(value) => onChange(value === true)}
        />
        <Label htmlFor={id} className="font-normal">
          {column.name}
        </Label>
      </div>
      <FieldError id={id} problem={problem} />
    </div>
  );
}

function OptionsField({
  column,
  field,
  problem,
  readOnly,
  onChange,
}: FieldProps) {
  const id = fieldId(column);
  const list = Array.isArray(field) ? field : [];
  const picked = new Set(list);
  return (
    <fieldset
      className="grid gap-1.5"
      aria-describedby={problem ? `${id}-error` : undefined}
    >
      <legend className="mb-1.5 text-sm font-medium">{column.name}</legend>
      {(column.options ?? []).map((option, index) => (
        <div key={option} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${index}`}
            checked={picked.has(option)}
            disabled={readOnly}
            onCheckedChange={(value) =>
              onChange(
                value === true
                  ? [...list, option]
                  : list.filter((item) => item !== option),
              )
            }
          />
          <Label
            htmlFor={`${id}-${index}`}
            className="min-w-0 font-normal break-words"
          >
            {option}
          </Label>
        </div>
      ))}
      <FieldError id={id} problem={problem} />
    </fieldset>
  );
}

function TextField({
  column,
  field,
  problem,
  readOnly,
  placeholder,
  onChange,
}: FieldProps) {
  const id = fieldId(column);
  const shared = {
    id,
    value: typeof field === "string" ? field : "",
    placeholder,
    readOnly,
    "aria-invalid": problem ? true : undefined,
    "aria-describedby": problem ? `${id}-error` : undefined,
    // Marked by weight, not colour alone: the brand draws errors in ink.
    className:
      "aria-invalid:border-foreground aria-invalid:ring-1 aria-invalid:ring-foreground",
  };
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{column.name}</Label>
      {column.type === "long_text" ? (
        <Textarea
          {...shared}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : column.type === "single_select" ? (
        <select
          {...shared}
          disabled={readOnly}
          className={withEditableTextSize(
            "bg-background h-10 rounded-md border px-3 py-2",
          )}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="" />
          {(column.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...shared}
          autoComplete="off"
          type={INPUT_TYPES[column.type] ?? "text"}
          inputMode={column.type === "number" ? "decimal" : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <FieldError id={id} problem={problem} />
    </div>
  );
}
