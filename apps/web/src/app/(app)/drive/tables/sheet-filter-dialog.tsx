"use client";
import type { TableColumn, TableView } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { parseTableInput, tableError } from "./table-value";

type Filter = NonNullable<TableView["definition"]["filters"]>[number];

/** Operators each column type offers. */
function operators(column: TableColumn): Filter["operator"][] {
  switch (column.type) {
    case "text":
    case "long_text":
    case "url":
    case "email":
      return ["contains", "starts_with", "equals", "not_equals", "empty"];
    case "multiple_select":
      return ["contains", "empty"];
    case "number":
    case "date":
      return ["equals", "gt", "lt", "empty"];
    case "single_select":
      return ["equals", "not_equals", "empty"];
    default:
      return ["equals", "empty"];
  }
}
/** The word for an operator: dates read after and before, numbers greater and less. */
export function operatorKey(
  column: Pick<TableColumn, "type">,
  op: Filter["operator"],
) {
  return column.type === "date" && (op === "gt" || op === "lt")
    ? op === "gt"
      ? "after"
      : "before"
    : op;
}

/** One filter on one column: an operator and a value, applied to the view. */
export function SheetFilterDialog({
  column,
  current,
  onApply,
  onClose,
}: {
  column: TableColumn;
  current?: Filter;
  onApply: (filter: Filter | null) => void;
  onClose: () => void;
}) {
  const t = useTranslations("App.Tables");
  const ops = operators(column);
  const [operator, setOperator] = useState<Filter["operator"]>(
    current?.operator ?? ops[0],
  );
  const [value, setValue] = useState(
    Array.isArray(current?.value)
      ? current.value.join("; ")
      : String(current?.value ?? ""),
  );
  const [error, setError] = useState("");
  const options = column.options ?? [];

  function apply() {
    try {
      if (operator === "empty")
        return onApply({ columnId: column.id, operator });
      const typed =
        operator === "equals" ||
        operator === "not_equals" ||
        operator === "gt" ||
        operator === "lt"
          ? parseTableInput(column, value)
          : column.type === "multiple_select"
            ? [value]
            : value;
      if (typed === null || typed === "") throw new Error("Invalid number");
      onApply({ columnId: column.id, operator, value: typed });
    } catch (e) {
      setError(tableError(e, t));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {t("sheet.filterTitle", { column: column.name })}
          </DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <select
            aria-label={t("sheet.operator")}
            value={operator}
            onChange={(event) =>
              setOperator(event.target.value as Filter["operator"])
            }
            className="bg-background h-9 rounded-md border px-2 text-sm"
          >
            {ops.map((op) => (
              <option key={op} value={op}>
                {t(`sheet.op.${operatorKey(column, op)}`)}
              </option>
            ))}
          </select>
          {operator !== "empty" &&
            (options.length ? (
              <select
                aria-label={t("sheet.value")}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                className="bg-background h-9 rounded-md border px-2 text-sm"
              >
                <option value="" />
                {options.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            ) : column.type === "checkbox" ? (
              <select
                aria-label={t("sheet.value")}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                className="bg-background h-9 rounded-md border px-2 text-sm"
              >
                <option value="true">{t("yes")}</option>
                <option value="false">{t("no")}</option>
              </select>
            ) : (
              <Input
                // biome-ignore lint/a11y/noAutofocus: the dialog opens to type
                autoFocus
                aria-label={t("sheet.value")}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            ))}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            {current && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => onApply(null)}
              >
                {t("clearFilter")}
              </Button>
            )}
            <Button type="submit">{t("sheet.apply")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
