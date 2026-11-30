"use client";
import type { Company } from "@sokosumi/core-client";
import { Plus, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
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
import { PersonSheet } from "./person-sheet";

const CELL = "px-3 py-2";

/** One row per person; the row opens their details beside the table. */
export function TeamPanel({ company }: { company: Company }) {
  const t = useTranslations("App.Company.team");
  const format = useFormatter();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = company.people.find((person) => person.id === openId) ?? null;

  if (company.people.length === 0)
    return (
      <>
        <EmptyState
          icon={Users}
          title={t("emptyTitle")}
          description={company.access.manage ? t("empty") : t("emptyMember")}
          action={
            company.access.manage ? (
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus aria-hidden className="size-4" />
                {t("addPerson")}
              </Button>
            ) : undefined
          }
        />
        {adding ? <AddPersonDialog onClose={() => setAdding(false)} /> : null}
      </>
    );

  return (
    <div className="grid gap-4">
      {company.access.manage ? (
        <div className="flex">
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t("addPerson")}
          </Button>
        </div>
      ) : null}
      <div className="border-border-tertiary overflow-x-auto rounded-xl border">
        <Table className="min-w-[800px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={CELL}>{t("columns.name")}</TableHead>
              <TableHead className={CELL}>{t("columns.role")}</TableHead>
              <TableHead className={CELL}>{t("columns.start")}</TableHead>
              <TableHead className={CELL}>{t("columns.type")}</TableHead>
              <TableHead className={CELL}>{t("columns.location")}</TableHead>
              <TableHead className={CELL}>{t("columns.manager")}</TableHead>
              <TableHead className={cn(CELL, "text-right")}>
                {t("columns.holidays")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {company.people.map((person) => (
              <TableRow
                key={person.id}
                className={cn(
                  "cursor-pointer",
                  openId === person.id && "bg-quinary",
                )}
                onClick={(event) => {
                  opener.current = event.currentTarget.querySelector("button");
                  setOpenId(person.id);
                }}
              >
                <TableCell className={CELL}>
                  {/* The row's click is mouse-only; this button is the keyboard's way in. */}
                  <button
                    type="button"
                    className="focus-visible:ring-ring min-w-0 rounded-sm text-start font-medium outline-hidden focus-visible:ring-2"
                    onClick={(event) => {
                      event.stopPropagation();
                      opener.current = event.currentTarget;
                      setOpenId(person.id);
                    }}
                  >
                    {person.name}
                  </button>
                </TableCell>
                <TableCell className={CELL}>{person.roleTitle}</TableCell>
                <TableCell className={cn(CELL, "tabular-nums")}>
                  {person.startDate
                    ? format.dateTime(
                        new Date(`${person.startDate}T00:00:00`),
                        {
                          dateStyle: "medium",
                        },
                      )
                    : null}
                </TableCell>
                <TableCell className={CELL}>{person.employmentType}</TableCell>
                <TableCell className={CELL}>{person.location}</TableCell>
                <TableCell className={CELL}>
                  {personNameOf(company.people, person.managerId)}
                </TableCell>
                <TableCell className={cn(CELL, "text-right tabular-nums")}>
                  {person.remainingDays === null ? (
                    <span className="text-muted-foreground">
                      {t("noAllowance")}
                    </span>
                  ) : (
                    t("daysLeft", { count: person.remainingDays })
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {adding ? <AddPersonDialog onClose={() => setAdding(false)} /> : null}
      <PersonSheet
        person={open}
        company={company}
        onClose={() => setOpenId(null)}
        onCloseAutoFocus={() => opener.current?.focus()}
      />
    </div>
  );
}

function AddPersonDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [startDate, setStartDate] = useState("");
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError(t("addDialog.nameRequired"));
      return;
    }
    const added = await run(() =>
      companyService.addPerson({
        name: name.trim(),
        roleTitle: roleTitle.trim() || null,
        startDate: startDate || null,
      }),
    );
    if (added) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("addDialog.title")}</DialogTitle>
            <DialogDescription>{t("addDialog.description")}</DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Field
            label={t("fields.name")}
            value={name}
            onChange={setName}
            required
          />
          <Field
            label={t("fields.roleTitle")}
            value={roleTitle}
            onChange={setRoleTitle}
          />
          <Field
            label={t("fields.startDate")}
            type="date"
            value={startDate}
            onChange={setStartDate}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={busy}>
              {tc("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
