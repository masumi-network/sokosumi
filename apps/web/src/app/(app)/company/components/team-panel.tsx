"use client";
import type { Company, Member } from "@sokosumi/core-client";
import { ChevronRight, Plus, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { useOrganizationMembers } from "@/app/fundraising/use-fundraising";
import { EmptyState } from "@/components/common/empty-state";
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
import { personNameOf } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { CompanyPage } from "./company-page";
import { Field } from "./field";
import { PersonSheet } from "./person-sheet";

const NO_MEMBER = "none";

/** One row per person; the row opens their details beside the list. */
export function TeamPanel({
  company: initialData,
  viewerUserId,
}: {
  company: Company;
  viewerUserId: string;
}) {
  // The page hands over the first read; every write after it reloads the query.
  const company = useCompany(initialData).data ?? initialData;
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const members = useOrganizationMembers();
  const memberOf = (userId: string | null) =>
    userId
      ? members.data?.find((member) => member.user.id === userId)
      : undefined;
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
                  <Avatar className="size-9 shrink-0">
                    {memberOf(person.userId)?.user.image ? (
                      <AvatarImage
                        src={memberOf(person.userId)?.user.image ?? undefined}
                        alt=""
                      />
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
        )}
      </div>
      {adding ? (
        <AddPersonDialog
          members={(members.data ?? []).filter(
            (member) =>
              !company.people.some(
                (person) => person.userId === member.user.id,
              ),
          )}
          onClose={() => setAdding(false)}
        />
      ) : null}
      <PersonSheet
        person={open}
        company={company}
        viewerUserId={viewerUserId}
        onClose={() => setOpenId(null)}
        onCloseAutoFocus={() => opener.current?.focus()}
      />
    </CompanyPage>
  );
}

/** A new row, typed or picked from the organization's members, who then see their own row. */
function AddPersonDialog({
  members,
  onClose,
}: {
  /** Members without a row yet. */
  members: Member[];
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const [memberId, setMemberId] = useState(NO_MEMBER);
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [startDate, setStartDate] = useState("");
  const [error, setError] = useState("");
  const member = members.find((candidate) => candidate.user.id === memberId);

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
        userId: member?.user.id ?? null,
        email: member?.user.email ?? null,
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
          {members.length > 0 ? (
            <div className="grid gap-1.5">
              <Label>{t("fields.userId")}</Label>
              <Select
                value={memberId}
                onValueChange={(value) => {
                  setMemberId(value);
                  const picked = members.find(
                    (candidate) => candidate.user.id === value,
                  );
                  if (picked && !name.trim()) setName(picked.user.name);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_MEMBER}>
                    {t("fields.noUser")}
                  </SelectItem>
                  {members.map((candidate) => (
                    <SelectItem
                      key={candidate.user.id}
                      value={candidate.user.id}
                    >
                      {candidate.user.name || candidate.user.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">{t("memberHint")}</p>
            </div>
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
