"use client";
import type { Company, CompanyLeaveKind } from "@sokosumi/core-client";
import { ArrowUpRight, CalendarOff, Download, Plus, X } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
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
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { personNameOf } from "../company-view";
import { useCompanyWrite } from "../use-company";
import { Field } from "./field";

const KINDS: CompanyLeaveKind[] = ["HOLIDAY", "SICK", "OTHER"];
const CELL = "px-3 py-2";

/** Days away per person, with the year's allowance; each shows in the Calendar. */
export function HolidaysPanel({ company }: { company: Company }) {
  const t = useTranslations("App.Company.holidays");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const { run, busy } = useCompanyWrite();
  const [adding, setAdding] = useState(false);
  const date = (value: string) =>
    format.dateTime(new Date(`${value}T00:00:00`), { dateStyle: "medium" });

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
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => setAdding(true)}
          disabled={company.people.length === 0}
        >
          <Plus aria-hidden className="size-4" />
          {t("addLeave")}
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
        <Button asChild size="sm" variant="outline" className="ml-auto">
          <Link href="/calendar?types=leave">
            {t("openCalendar")}
            <ArrowUpRight aria-hidden className="size-4" />
          </Link>
        </Button>
      </div>

      {company.people.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {company.people.map((person) => (
            <li
              key={person.id}
              className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-0.5 p-3")}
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
            </li>
          ))}
        </ul>
      ) : null}

      {company.leave.length === 0 ? (
        <EmptyState
          icon={CalendarOff}
          title={t("emptyTitle")}
          description={
            company.people.length === 0 ? t("emptyNoPeople") : t("empty")
          }
        />
      ) : (
        <div className="border-border-tertiary overflow-x-auto rounded-xl border">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={CELL}>{t("columns.person")}</TableHead>
                <TableHead className={CELL}>{t("columns.from")}</TableHead>
                <TableHead className={CELL}>{t("columns.to")}</TableHead>
                <TableHead className={CELL}>{t("columns.kind")}</TableHead>
                <TableHead className={cn(CELL, "text-right")}>
                  {t("columns.days")}
                </TableHead>
                <TableHead className={CELL}>{t("columns.note")}</TableHead>
                <TableHead className={cn(CELL, "w-12")} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {company.leave.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className={cn(CELL, "font-medium")}>
                    {personNameOf(company.people, row.personId)}
                  </TableCell>
                  <TableCell className={cn(CELL, "tabular-nums")}>
                    {date(row.from)}
                  </TableCell>
                  <TableCell className={cn(CELL, "tabular-nums")}>
                    {date(row.to)}
                  </TableCell>
                  <TableCell className={CELL}>
                    {t(`kinds.${row.kind}`)}
                  </TableCell>
                  <TableCell className={cn(CELL, "text-right tabular-nums")}>
                    {row.days}
                  </TableCell>
                  <TableCell
                    className={cn(
                      CELL,
                      "text-muted-foreground max-w-64 truncate",
                    )}
                  >
                    {row.note}
                  </TableCell>
                  <TableCell className={cn(CELL, "text-right")}>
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
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {adding ? (
        <AddLeaveDialog company={company} onClose={() => setAdding(false)} />
      ) : null}
    </div>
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
  const [personId, setPersonId] = useState(company.people[0]?.id ?? "");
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
    const added = await run(() =>
      companyService.addLeave({
        personId,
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
            <Label>{t("fields.person")}</Label>
            <Select value={personId} onValueChange={setPersonId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {company.people.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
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
            <Button type="submit" loading={busy} disabled={!personId}>
              {tc("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
