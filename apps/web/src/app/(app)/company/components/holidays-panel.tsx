"use client";
import type { Company, CompanyLeaveKind } from "@sokosumi/core-client";
import { ArrowUpRight, CalendarOff, Download, Plus, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
import { PageEmpty } from "@/components/common/page-empty";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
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
import { personKey, personNameOf } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";
import { LeaveMeetings } from "./leave-meetings";

const KINDS: CompanyLeaveKind[] = ["HOLIDAY", "SICK", "OTHER"];

type LeaveColumn = "from" | "to" | "kind" | "days" | "note";

/** Days away per person, with the year's allowance, and the Calendar filtered to them. */
export function HolidaysPanel({
  company: initialData,
  viewerUserId,
  calendar,
}: {
  company: Company;
  viewerUserId: string;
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

  const range = (from: string, to: string) =>
    from === to ? date(from) : `${date(from)} – ${date(to)}`;
  const columns: ListColumn<LeaveColumn>[] = [
    {
      id: "from",
      label: t("columns.from"),
      className: "hidden w-32 @xl/list:table-cell",
    },
    {
      id: "to",
      label: t("columns.to"),
      className: "hidden w-32 @xl/list:table-cell",
    },
    {
      id: "kind",
      label: t("columns.kind"),
      className: "hidden w-28 @4xl/list:table-cell",
    },
    { id: "days", label: t("columns.days"), className: "w-20" },
    {
      id: "note",
      label: t("columns.note"),
      className: "hidden w-56 @4xl/list:table-cell",
    },
  ];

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

      {company.leave.length === 0 ? (
        <PageEmpty
          kind="first"
          icon={CalendarOff}
          title={t("emptyTitle")}
          description={t("empty")}
        />
      ) : (
        <ListTable
          label={tc("tabs.holidays")}
          title={t("columns.person")}
          columns={columns}
          actionsLabel={tc("remove")}
        >
          {company.leave.map((row) => (
            <ListRow
              key={row.id}
              columns={columns}
              title={personNameOf(company.people, row.personId)}
              // The columns a narrow list has no room for.
              below={
                <p className="text-muted-foreground truncate @4xl/list:hidden">
                  <span className="@xl/list:hidden">
                    {range(row.from, row.to)} ·{" "}
                  </span>
                  {t(`kinds.${row.kind}`)}
                  {row.note ? ` · ${row.note}` : ""}
                </p>
              }
              cells={{
                from: date(row.from),
                to: date(row.to),
                kind: t(`kinds.${row.kind}`),
                days: t("days", { count: row.days }),
                note: row.note,
              }}
              actions={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={tc("remove")}
                  disabled={busy}
                  onClick={() =>
                    void run(() => companyService.removeLeave(row.id))
                  }
                >
                  <X aria-hidden className="size-4" />
                </Button>
              }
            />
          ))}
        </ListTable>
      )}

      {calendar ? (
        <section className="flex min-w-0 flex-col gap-2">
          <h2 className="text-sm font-semibold">{t("calendarTitle")}</h2>
          {calendar}
        </section>
      ) : null}

      {adding ? (
        <AddLeaveDialog
          company={company}
          viewerUserId={viewerUserId}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </CompanyPage>
  );
}

function AddLeaveDialog({
  company,
  viewerUserId,
  onClose,
}: {
  company: Company;
  viewerUserId: string;
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.holidays");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const today = new Date().toISOString().slice(0, 10);
  // The account or the row: a member's row is made with their first leave.
  // It opens on yourself, the person most days away are recorded for.
  const [personKeyValue, setPersonKeyValue] = useState(() => {
    const first =
      company.people.find((person) => person.userId === viewerUserId) ??
      company.people[0];
    return first ? personKey(first) : "";
  });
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
    const person = company.people.find(
      (candidate) => personKey(candidate) === personKeyValue,
    );
    if (!person) return;
    const added = await run(() =>
      companyService.addLeave({
        ...(person.id
          ? { personId: person.id }
          : { userId: person.userId ?? "" }),
        from,
        to,
        kind,
        note: note.trim() || null,
      }),
    );
    if (added) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid min-w-0 gap-4">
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
            <Label>{t("fields.person")}</Label>
            <Select value={personKeyValue} onValueChange={setPersonKeyValue}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {company.people.map((person) => (
                  <SelectItem key={personKey(person)} value={personKey(person)}>
                    {person.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
          {/* Your own calendar only: a teammate's meetings are theirs. */}
          {personKeyValue === viewerUserId ? (
            <LeaveMeetings from={from} to={to} viewerUserId={viewerUserId} />
          ) : null}
          <div className="grid gap-1.5">
            <Label>{t("fields.kind")}</Label>
            <Select
              value={kind}
              onValueChange={(value) => {
                const next = KINDS.find((candidate) => candidate === value);
                if (next) setKind(next);
              }}
            >
              <SelectTrigger>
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
