"use client";
import type { Company } from "@sokosumi/core-client";
import { ChevronRight, Plus, Users } from "lucide-react";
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
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { personNameOf } from "../company-view";
import { useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";
import { PersonSheet } from "./person-sheet";

/** One row per person; the row opens their details beside the list. */
export function TeamPanel({ company }: { company: Company }) {
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = company.people.find((person) => person.id === openId) ?? null;
  const manager = (id: string | null) => {
    const name = personNameOf(company.people, id);
    return name ? t("reportsTo", { name }) : null;
  };
  const initials = (name: string) =>
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("");

  return (
    <CompanyPage
      title={tc("tabs.team")}
      description={t("people", { count: company.people.length })}
      actions={
        company.access.manage ? (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t("addPerson")}
          </Button>
        ) : undefined
      }
    >
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {company.people.length === 0 ? (
          <EmptyState
            icon={Users}
            title={t("emptyTitle")}
            description={company.access.manage ? t("empty") : t("emptyMember")}
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {company.people.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  className={cn(
                    HOLDER_ITEM_CLASS,
                    HOLDER_ITEM_HOVER_CLASS,
                    "focus-visible:ring-ring flex min-h-14 w-full items-center gap-3 px-3 py-2 text-start outline-none focus-visible:ring-2",
                    openId === person.id && "bg-accent",
                  )}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setOpenId(person.id);
                  }}
                >
                  <span
                    aria-hidden
                    className="bg-quinary text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-medium"
                  >
                    {initials(person.name)}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">
                      {person.name}
                    </span>
                    <span className="text-muted-foreground truncate text-xs">
                      {[
                        person.roleTitle,
                        person.location,
                        manager(person.managerId),
                      ]
                        .filter(Boolean)
                        .join(" · ") || t("noDetailsYet")}
                    </span>
                  </span>
                  <span className="text-muted-foreground hidden shrink-0 flex-col items-end text-xs tabular-nums sm:flex">
                    {person.startDate ? (
                      <span>
                        {t("since", {
                          date: format.dateTime(
                            new Date(`${person.startDate}T00:00:00Z`),
                            { dateStyle: "medium", timeZone: "UTC" },
                          ),
                        })}
                      </span>
                    ) : null}
                    <span>
                      {person.remainingDays === null
                        ? t("noAllowance")
                        : t("daysLeftShort", { count: person.remainingDays })}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {adding ? <AddPersonDialog onClose={() => setAdding(false)} /> : null}
      <PersonSheet
        person={open}
        company={company}
        onClose={() => setOpenId(null)}
        onCloseAutoFocus={() => opener.current?.focus()}
      />
    </CompanyPage>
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
