"use client";
import type { Company } from "@sokosumi/core-client";
import { ChevronRight, UserPlus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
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
import { personKey, personNameOf } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";
import { PersonSheet } from "./person-sheet";

/**
 * Every organization member is on the team; the row opens their details
 * beside the list. People without a Sokosumi account get a row of their own.
 */
export function TeamPanel({
  company: initialData,
  viewerUserId,
  members: accounts,
}: {
  company: Company;
  viewerUserId: string;
  /** The organization's accounts and invitations, rendered by the page. */
  members?: ReactNode;
}) {
  // The page hands over the first read; every write after it reloads the query.
  const company = useCompany(initialData).data ?? initialData;
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const [adding, setAdding] = useState(false);
  // The account, not the row id: a member's row appears on their first write.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open =
    company.people.find((person) => personKey(person) === openKey) ?? null;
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
      actions={
        company.access.manage ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <UserPlus aria-hidden className="size-4" />
            {t("addPerson")}
          </Button>
        ) : undefined
      }
    >
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        <ul className="flex flex-col gap-2">
          {company.people.map((person) => (
            <li key={personKey(person)}>
              <button
                type="button"
                className={cn(
                  HOLDER_ITEM_CLASS,
                  HOLDER_ITEM_HOVER_CLASS,
                  "focus-visible:ring-ring flex min-h-14 w-full items-center gap-3 px-3 py-2 text-start outline-none focus-visible:ring-2",
                  openKey === personKey(person) && "bg-accent",
                )}
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  setOpenKey(personKey(person));
                }}
              >
                <Avatar className="size-9 shrink-0">
                  {person.image ? (
                    <AvatarImage src={person.image} alt="" />
                  ) : null}
                  <AvatarFallback className="bg-quinary text-muted-foreground text-xs font-medium">
                    {initials(person.name)}
                  </AvatarFallback>
                </Avatar>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                    <span className="truncate">{person.name}</span>
                    {person.userId === viewerUserId ? (
                      <Badge variant="secondary">{t("you")}</Badge>
                    ) : null}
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
      </div>
      {accounts}
      {adding ? <AddPersonDialog onClose={() => setAdding(false)} /> : null}
      <PersonSheet
        person={open}
        company={company}
        viewerUserId={viewerUserId}
        onClose={() => setOpenKey(null)}
        onCloseAutoFocus={() => opener.current?.focus()}
      />
    </CompanyPage>
  );
}

/** Someone without a Sokosumi account: a row of their own, never linked. */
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
