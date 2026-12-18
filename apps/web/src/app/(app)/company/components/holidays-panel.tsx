"use client";
import type { Company, CompanyLeaveKind } from "@sokosumi/core-client";
import { ArrowUpRight, CalendarOff, Download, Plus, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/empty-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { closureSplit, personKey, personNameOf } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";

const KINDS: CompanyLeaveKind[] = ["HOLIDAY", "SICK", "OTHER"];
/** The person choice that records the same days for the whole team. */
const EVERYONE = "everyone";

/** Days away per person, with the year's allowance, and the Calendar filtered to them. */
export function HolidaysPanel({
  company: initialData,
  calendar,
}: {
  company: Company;
  /** The workspace Calendar, filtered to leave, rendered by the page. */
  calendar?: ReactNode;
}) {
  const company = useCompany(initialData).data ?? initialData;
  const t = useTranslations("App.Company.holidays");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const { run, busy } = useCompanyWrite();
  const [adding, setAdding] = useState(false);
  const date = (value: string) =>
    format.dateTime(new Date(`${value}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  // Newest first; rows that start the same day (one closure) by name.
  const leaveRows = company.leave
    .map((row) => ({ row, name: personNameOf(company.people, row.personId) }))
    .sort(
      (a, b) =>
        b.row.from.localeCompare(a.row.from) ||
        (a.name ?? "").localeCompare(b.name ?? ""),
    );

  async function exportCsv() {
    const csv = await run(() => companyService.leaveCsv());
    if (typeof csv !== "string") return;
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `holidays-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <CompanyPage
      title={tc("tabs.holidays")}
      actions={
        <>
          <Button asChild size="sm" variant="outline">
            <Link href="/calendar?types=leave">
              {t("openCalendar")}
              <ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={exportCsv}
            disabled={company.leave.length === 0}
          >
            <Download aria-hidden className="size-4" />
            {t("export")}
          </Button>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t("addLeave")}
          </Button>
        </>
      }
    >
      {company.people.length > 0 ? (
        <div
          className={cn(
            HOLDER_CLASS,
            "grid gap-2 sm:grid-cols-2 xl:grid-cols-4",
          )}
        >
          {company.people.map((person) => (
            <div
              key={personKey(person)}
              className={cn(
                HOLDER_ITEM_CLASS,
                "flex flex-col gap-0.5 px-3 py-2",
              )}
            >
              <span className="truncate text-sm font-medium">
                {person.name}
              </span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {person.allowanceDays === null
                  ? t("allowanceNone", { taken: person.holidayDaysTaken })
                  : t("allowance", {
                      taken: person.holidayDaysTaken,
                      allowance: person.allowanceDays,
                    })}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {company.leave.length === 0 ? (
          <EmptyState
            icon={CalendarOff}
            title={t("emptyTitle")}
            description={t("empty")}
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {leaveRows.map(({ row, name }) => (
              <li
                key={row.id}
                className={cn(
                  HOLDER_ITEM_CLASS,
                  "flex min-h-14 items-center gap-3 px-3 py-2",
                )}
              >
                {/* Phone: dates under the name, so closure rows that share
                    dates still show whose they are. */}
                <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                  <span className="flex min-w-0 flex-col sm:flex-1">
                    <span className="truncate text-sm font-medium">{name}</span>
                    <span className="text-muted-foreground truncate text-xs">
                      {t(`kinds.${row.kind}`)}
                      {row.note ? ` · ${row.note}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col text-xs tabular-nums sm:items-end">
                    <span>
                      {date(row.from)}
                      {row.from !== row.to ? ` – ${date(row.to)}` : ""}
                    </span>
                    <span className="text-muted-foreground">
                      {t("days", { count: row.days })}
                    </span>
                  </span>
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("removeFor", { name: name ?? "" })}
                  disabled={busy}
                  onClick={() =>
                    void run(() => companyService.removeLeave(row.id))
                  }
                >
                  <X aria-hidden className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {calendar ? (
        <div className={cn(HOLDER_CLASS, "p-2")}>
          <h3 className="px-1 pt-1 pb-2 text-sm font-semibold">
            {t("calendarTitle")}
          </h3>
          {calendar}
        </div>
      ) : null}

      {adding ? (
        <AddLeaveDialog company={company} onClose={() => setAdding(false)} />
      ) : null}
    </CompanyPage>
  );
}

function AddLeaveDialog({
  company,
  onClose,
}: {
  company: Company;
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.holidays");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const today = new Date().toISOString().slice(0, 10);
  // The account or the row: a member's row is made with their first leave.
  const [personKeyValue, setPersonKeyValue] = useState(
    company.people[0] ? personKey(company.people[0]) : "",
  );
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [kind, setKind] = useState<CompanyLeaveKind>("HOLIDAY");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (to < from) {
      setError(t("endBeforeStart"));
      return;
    }
    const leaveFor = (person: Company["people"][number]) =>
      companyService.addLeave({
        ...(person.id
          ? { personId: person.id }
          : { userId: person.userId ?? "" }),
        from,
        to,
        kind,
        note: note.trim() || null,
      });
    if (personKeyValue === EVERYONE) {
      const { record, skipped } = closureSplit(company, from, to);
      const made = await run(async () =>
        (await Promise.allSettled(record.map(leaveFor))).flatMap((result) =>
          result.status === "fulfilled" ? [result.value.id] : [],
        ),
      );
      if (!made) return;
      toast.success(
        t("closure.done", {
          count: made.length,
          skipped: skipped.length,
          failed: record.length - made.length,
        }),
        made.length > 0
          ? {
              // Long enough to read the counts and reach Undo.
              duration: 15_000,
              action: {
                label: t("closure.undo"),
                onClick: () =>
                  void run(() =>
                    Promise.all(
                      made.map((id) => companyService.removeLeave(id)),
                    ),
                  ),
              },
            }
          : undefined,
      );
      onClose();
      return;
    }
    const person = company.people.find(
      (candidate) => personKey(candidate) === personKeyValue,
    );
    if (!person) return;
    const added = await run(() => leaveFor(person));
    if (added) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("dialog.title")}</DialogTitle>
            <DialogDescription>{t("dialog.description")}</DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="leave-person">{t("fields.person")}</Label>
            <Select value={personKeyValue} onValueChange={setPersonKeyValue}>
              <SelectTrigger id="leave-person">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {company.access.manage && company.people.length > 1 ? (
                  <SelectItem value={EVERYONE}>
                    {t("closure.everyone", { count: company.people.length })}
                  </SelectItem>
                ) : null}
                {company.people.map((person) => (
                  <SelectItem key={personKey(person)} value={personKey(person)}>
                    {person.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {personKeyValue === EVERYONE ? (
              <p className="text-muted-foreground text-xs">
                {t("closure.hint")}
              </p>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("fields.from")}
              type="date"
              value={from}
              onChange={setFrom}
              required
            />
            <Field
              label={t("fields.to")}
              type="date"
              value={to}
              onChange={setTo}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="leave-kind">{t("fields.kind")}</Label>
            <Select
              value={kind}
              onValueChange={(value) => {
                const next = KINDS.find((candidate) => candidate === value);
                if (next) setKind(next);
              }}
            >
              <SelectTrigger id="leave-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KINDS.map((candidate) => (
                  <SelectItem key={candidate} value={candidate}>
                    {t(`kinds.${candidate}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Field label={t("fields.note")} value={note} onChange={setNote} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={busy} disabled={!personKeyValue}>
              {tc("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
