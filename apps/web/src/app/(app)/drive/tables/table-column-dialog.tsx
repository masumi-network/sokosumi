"use client";
import type { DataTable, TableColumn } from "@sokosumi/core-client";
import { tableCount, tableCountText } from "@sokosumi/utils";
import { CircleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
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
import { TABLE_TYPES } from "./table-create-dialog";
import { isTableRejection } from "./table-mutations";
import { parseTableInput, tableError, tableValueText } from "./table-value";
export function TableColumnDialog({
  table,
  column,
  onClose,
  onSaved,
}: {
  table: DataTable;
  column?: TableColumn;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("App.Tables");
  const [baseTable, setBaseTable] = useState(table);
  const [latestTable, setLatestTable] = useState<DataTable>();
  const [name, setName] = useState(column?.name ?? "");
  const [description, setDescription] = useState(column?.description ?? "");
  const [type, setType] = useState<TableColumn["type"]>(column?.type ?? "text");
  const [options, setOptions] = useState(column?.options?.join("; ") ?? "");
  const [defaultText, setDefaultText] = useState(() =>
    defaultValueText(column?.defaultValue ?? null),
  );
  const [counts, setCounts] = useState(() => isCounting(column?.defaultValue));
  // An untouched default is left out of the save, so Core keeps the latest one.
  const defaultTouched = useRef(false);
  const [defaultInvalid, setDefaultInvalid] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [reviewConflict, setReviewConflict] = useState(false);
  const [request, setRequest] =
    useState<Parameters<typeof dataTableService.update>[1]>();
  const [columnId] = useState(() => column?.id ?? crypto.randomUUID());
  async function reloadLatest() {
    setLatestTable(undefined);
    setPending(true);
    try {
      const latest = await dataTableService.get(table.id);
      setBaseTable(latest);
      setLatestTable(latest);
      setError("");
    } catch (error) {
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  function changeDefault(text: string) {
    setDefaultText(text);
    defaultTouched.current = true;
    setDefaultInvalid(false);
  }
  async function handleSave() {
    const optionList = splitOptions(options);
    let defaultValue: TableColumn["defaultValue"] = null;
    if (counts) {
      defaultValue = { countFrom: defaultText.trim() };
      if (!tableCount({ type, defaultValue })) {
        setDefaultInvalid(true);
        document.getElementById("column-default")?.focus();
        return;
      }
    } else if (type !== "last_updated")
      try {
        defaultValue = parseTableInput(
          { type, options: optionList },
          defaultText,
        );
      } catch {
        setDefaultInvalid(true);
        document.getElementById("column-default")?.focus();
        return;
      }
    setPending(true);
    try {
      const next = {
        id: columnId,
        name,
        description,
        type,
        options: optionList,
        ...(defaultTouched.current && { defaultValue }),
      };
      const body = request ?? {
        key: crypto.randomUUID(),
        version: baseTable.version,
        columns: column
          ? baseTable.columns.map((item) =>
              item.id === column.id ? next : item,
            )
          : [...baseTable.columns, next],
      };
      setRequest(body);
      await dataTableService.update(table.id, body);
      onSaved();
      onClose();
    } catch (error) {
      if (isTableRejection(error)) {
        setRequest(undefined);
        if (
          error &&
          typeof error === "object" &&
          "error" in error &&
          error.error === "Conflict"
        ) {
          setReviewConflict(true);
          await reloadLatest();
        }
      }
      setError(tableError(error, t));
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !pending && !request) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{column ? t("editColumn") : t("addColumn")}</DialogTitle>
          <DialogDescription>{t("columnDescription")}</DialogDescription>
        </DialogHeader>
        {reviewConflict && (
          <div role="alert" className="grid gap-2 rounded-md border p-3">
            <p className="text-sm">{t("columnConflictReview")}</p>
            <ul className="text-muted-foreground grid gap-1 text-sm">
              {latestTable?.columns.map((item) => (
                <li key={item.id}>
                  {item.name} · {t(`types.${item.type}`)}
                  {item.defaultValue != null &&
                    ` · ${t("defaultValue")}: ${defaultValueText(item.defaultValue)}`}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void reloadLatest()}
              >
                {t("reloadLatest")}
              </Button>
              <Button
                type="button"
                disabled={pending || !latestTable}
                onClick={() => setReviewConflict(false)}
              >
                {t("reviewLatest")}
              </Button>
            </div>
          </div>
        )}
        <fieldset
          disabled={pending || !!request || reviewConflict}
          className="grid gap-4"
        >
          <div className="grid gap-2">
            <Label htmlFor="column-name">{t("columnName")}</Label>
            <Input
              id="column-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="column-description">{t("description")}</Label>
            <Textarea
              id="column-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="column-type">{t("type")}</Label>
            <select
              id="column-type"
              className={withEditableTextSize(
                "bg-background h-10 rounded-md border px-3 py-2",
              )}
              value={type}
              onChange={(event) => {
                setType(event.target.value as TableColumn["type"]);
                changeDefault("");
                setCounts(false);
              }}
            >
              {TABLE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`types.${type}`)}
                </option>
              ))}
            </select>
            {type === "last_updated" && (
              <p className="text-muted-foreground text-sm">
                {t("lastUpdatedHint")}
              </p>
            )}
          </div>
          {type.includes("select") && (
            <div className="grid gap-2">
              <Label htmlFor="column-options">{t("options")}</Label>
              <Input
                id="column-options"
                value={options}
                onChange={(event) => setOptions(event.target.value)}
              />
            </div>
          )}
          {type !== "last_updated" && (
            <ColumnDefaultField
              type={type}
              options={splitOptions(options)}
              value={defaultText}
              invalid={defaultInvalid}
              counts={counts}
              onChange={changeDefault}
              onCountsChange={(next) => {
                setCounts(next);
                changeDefault(defaultText);
              }}
            />
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
        </fieldset>
        <DialogFooter>
          <Button
            onClick={() => void handleSave()}
            loading={pending}
            disabled={reviewConflict}
          >
            {request ? t("retry") : t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function splitOptions(text: string) {
  return text
    .split(";")
    .map((value) => value.trim())
    .filter(Boolean);
}

function isCounting(
  value: TableColumn["defaultValue"] | undefined,
): value is { countFrom: string } {
  return !!value && typeof value === "object" && "countFrom" in value;
}
function defaultValueText(value: TableColumn["defaultValue"]) {
  return isCounting(value) ? value.countFrom : tableValueText(value);
}

/** The value a new row starts with, typed as a cell of this column. */
function ColumnDefaultField({
  type,
  options,
  value,
  invalid,
  counts,
  onChange,
  onCountsChange,
}: {
  type: TableColumn["type"];
  options: string[];
  value: string;
  invalid: boolean;
  counts: boolean;
  onChange: (value: string) => void;
  onCountsChange: (counts: boolean) => void;
}) {
  const t = useTranslations("App.Tables");
  const count = counts
    ? tableCount({ type, defaultValue: { countFrom: value.trim() } })
    : null;
  const offered =
    type === "checkbox"
      ? [
          ["true", t("yes")],
          ["false", t("no")],
        ]
      : type === "single_select"
        ? options.map((option) => [option, option])
        : null;
  // A stored default whose option was removed stays visible, not shown as None.
  const choices =
    offered && value && !offered.some(([option]) => option === value)
      ? [[value, t("defaultValueMissing", { value })], ...offered]
      : offered;
  const shared = {
    id: "column-default",
    "aria-describedby": invalid
      ? "column-default-error column-default-hint"
      : "column-default-hint",
    "aria-invalid": invalid || undefined,
    value,
  };
  return (
    <div className="grid gap-2">
      <Label htmlFor="column-default">
        {t(counts ? "countFirst" : "defaultValue")}
      </Label>
      {choices ? (
        <select
          {...shared}
          className={withEditableTextSize(
            "bg-background aria-invalid:border-destructive h-10 rounded-md border px-3 py-2",
          )}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{t("defaultValueNone")}</option>
          {choices.map(([option, label]) => (
            <option key={option} value={option}>
              {label}
            </option>
          ))}
        </select>
      ) : (
        <Input
          {...shared}
          type={
            type === "date" ? "date" : type === "number" ? "number" : "text"
          }
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {invalid && (
        <p
          id="column-default-error"
          className="text-destructive flex items-start gap-2 text-sm font-medium"
        >
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {t(
              !counts
                ? "defaultValueInvalid"
                : type === "number"
                  ? "countInvalidNumber"
                  : "countInvalid",
            )}
          </span>
        </p>
      )}
      <p id="column-default-hint" className="text-muted-foreground text-sm">
        {!counts
          ? t("defaultValueHint")
          : count
            ? t("countHint", {
                next: [1, 2]
                  .map((step) =>
                    type === "number"
                      ? String(count.start + step)
                      : tableCountText(count, count.start + step),
                  )
                  .join(", "),
              })
            : t("countHintEmpty")}
      </p>
      {(type === "text" || type === "number") && (
        <div className="flex items-center gap-2">
          <Checkbox
            id="column-counts"
            checked={counts}
            onCheckedChange={(checked) => onCountsChange(checked === true)}
          />
          <Label htmlFor="column-counts">{t("countUp")}</Label>
        </div>
      )}
    </div>
  );
}
