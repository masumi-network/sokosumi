"use client";
import type { Company } from "@sokosumi/core-client";
import { UserPlus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import {
  type ListColumn,
  ListRow,
  ListRowDetails,
  ListTable,
} from "@/components/list-table";
import { usePageListSearch } from "@/components/page-list-search";
import { PageListSearchField } from "@/components/page-list-search-field";
import { PageSearchNoMatches } from "@/components/page-search-no-matches";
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
import { companyService } from "@/lib/services/company.client";
import { personKey, personNameOf } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";
import { PersonSheet } from "./person-sheet";

type TeamColumn = "role" | "location" | "manager" | "start" | "holidays";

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
  // The open row, so closing the sheet puts the focus back on it.
  const openedRow = useRef<HTMLSpanElement | null>(null);
  const open =
    company.people.find((person) => personKey(person) === openKey) ?? null;
  const people = usePageListSearch(company.people, (person) => ({
    primary: [person.name],
    secondary: [
      person.roleTitle,
      person.location,
      personNameOf(company.people, person.managerId),
    ],
  }));
  const columns: ListColumn<TeamColumn>[] = [
    {
      id: "role",
      label: t("columns.role"),
      className: "hidden w-44 @xl/list:table-cell",
    },
    {
      id: "location",
      label: t("columns.location"),
      className: "hidden w-36 @4xl/list:table-cell",
    },
    {
      id: "manager",
      label: t("columns.manager"),
      className: "hidden w-40 @4xl/list:table-cell",
    },
    {
      id: "start",
      label: t("columns.start"),
      className: "hidden w-32 @3xl/list:table-cell",
    },
    {
      id: "holidays",
      label: t("columns.holidays"),
      className: "w-32",
    },
  ];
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
      search={<PageListSearchField />}
    >
      {people.length > 0 ? (
        <ListTable
          label={tc("tabs.team")}
          title={t("columns.name")}
          columns={columns}
        >
          {people.map((person) => {
            const key = personKey(person);
            const manager = personNameOf(company.people, person.managerId);
            const startDate = person.startDate
              ? format.dateTime(new Date(`${person.startDate}T00:00:00Z`), {
                  dateStyle: "medium",
                  timeZone: "UTC",
                })
              : null;
            return (
              <ListRow
                key={key}
                columns={columns}
                className={openKey === key ? "bg-accent" : undefined}
                lead={
                  <Avatar className="size-5">
                    {person.image ? (
                      <AvatarImage src={person.image} alt="" />
                    ) : null}
                    <AvatarFallback className="bg-quinary text-muted-foreground text-2xs font-medium">
                      {initials(person.name)}
                    </AvatarFallback>
                  </Avatar>
                }
                title={
                  <span ref={openKey === key ? openedRow : undefined}>
                    {person.name}
                  </span>
                }
                meta={
                  person.userId === viewerUserId ? (
                    <Badge variant="muted">{t("you")}</Badge>
                  ) : null
                }
                // The columns a narrow list has no room for.
                below={
                  <ListRowDetails
                    className="ps-7.5"
                    items={[
                      {
                        id: "role",
                        value: person.roleTitle,
                        className: "@xl/list:hidden",
                      },
                      {
                        id: "start",
                        value: startDate
                          ? t("since", { date: startDate })
                          : null,
                        className: "@3xl/list:hidden",
                      },
                      {
                        id: "location",
                        value: person.location,
                        className: "@4xl/list:hidden",
                      },
                      {
                        id: "manager",
                        value: manager
                          ? t("reportsTo", { name: manager })
                          : null,
                        className: "@4xl/list:hidden",
                      },
                    ]}
                  />
                }
                onOpen={() => setOpenKey(key)}
                cells={{
                  role: person.roleTitle,
                  location: person.location,
                  manager,
                  start: startDate,
                  holidays:
                    person.remainingDays === null
                      ? t("noAllowance")
                      : t("daysLeft", { count: person.remainingDays }),
                }}
              />
            );
          })}
        </ListTable>
      ) : (
        // The accounts below answer the same search.
        <PageSearchNoMatches />
      )}
      {accounts}
      {adding ? <AddPersonDialog onClose={() => setAdding(false)} /> : null}
      <PersonSheet
        person={open}
        company={company}
        viewerUserId={viewerUserId}
        onClose={() => setOpenKey(null)}
        onCloseAutoFocus={() => openedRow.current?.closest("button")?.focus()}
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
