"use client";
import type {
  Company,
  CompanyCompensation,
  CompanyPerson,
  CompanyPersonDetail,
  UpdateCompanyPersonRequest,
} from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, FileText, Plus, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { InlineField } from "@/app/contacts/components/inline-field";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { companyService } from "@/lib/services/company.client";
import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";
import { useScopedQuery } from "@/queries/scoped-queries";
import { parseWholeNumber, personKey } from "../company-view";
import {
  ensurePersonId,
  useCompanyOrganization,
  useCompanyWrite,
} from "../use-company";
import { ConfirmRemove } from "./confirm-remove";
import { Field } from "./field";

const NONE = "none";

const NO_COMPENSATION: CompanyCompensation = {
  salary: null,
  currency: null,
  equity: null,
  lastChangeAt: null,
  history: [],
  contractFileId: null,
  contractFileName: null,
};

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      {children}
    </div>
  );
}

/**
 * One person's details beside the list: work, personal, and for the owner
 * compensation. A member without a row yet reads as empty; the first save
 * makes the row.
 */
export function PersonSheet({
  person,
  company,
  viewerUserId,
  onClose,
  onCloseAutoFocus,
}: {
  person: CompanyPerson | null;
  company: Company;
  viewerUserId: string;
  onClose: () => void;
  onCloseAutoFocus: () => void;
}) {
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const cache = useQueryClient();
  const organizationId = useCompanyOrganization();
  const { run, busy } = useCompanyWrite();
  const [removing, setRemoving] = useState(false);
  const detailKey = [
    "company-person",
    person ? personKey(person) : "",
  ] as const;
  const detail = useScopedQuery({
    scope: organizationId,
    queryKey: detailKey,
    queryFn: () => companyService.person(person?.id ?? ""),
    enabled: organizationId !== null && person !== null && person.id !== null,
  });
  const { manage, compensation: canSeePay } = company.access;
  // Nothing written for this member yet, or the detail still on its way after
  // the first save: every field empty rather than a sheet that loses its sections.
  const row: CompanyPersonDetail | null =
    detail.data ??
    (person
      ? {
          ...person,
          email: null,
          phone: null,
          dateOfBirth: null,
          idNumbers: null,
          emergencyContact: null,
          ...(canSeePay ? { compensation: NO_COMPENSATION } : {}),
        }
      : null);
  const linked = person?.userId !== null;

  async function save(change: UpdateCompanyPersonRequest) {
    if (!person) return;
    await run(async () => {
      const id = await ensurePersonId(person);
      return companyService.updatePerson(id, change);
    });
    await cache.invalidateQueries({ queryKey: [organizationId, ...detailKey] });
  }
  const text = (value: string | null | undefined) => value ?? "";
  const date = (value: string | null | undefined) =>
    value
      ? format.dateTime(new Date(`${value}T00:00:00Z`), {
          dateStyle: "medium",
          timeZone: "UTC",
        })
      : undefined;

  return (
    <Sheet open={person !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseAutoFocus();
        }}
      >
        {person ? (
          <>
            <SheetHeader>
              <SheetTitle>{person.name}</SheetTitle>
              <SheetDescription>
                {[person.roleTitle, person.location]
                  .filter(Boolean)
                  .join(" · ") || t("sections.work")}
              </SheetDescription>
            </SheetHeader>
            <div className="grid gap-6 p-4">
              {person.userId === viewerUserId ? (
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
                  {t("ownRowHint")}
                  <Link
                    href="/account"
                    className="text-foreground inline-flex items-center gap-1 underline-offset-4 hover:underline"
                  >
                    {t("accountSettings")}
                    <ArrowUpRight aria-hidden className="size-3" />
                  </Link>
                </p>
              ) : null}
              <section className="grid gap-3">
                <h3 className="text-sm font-semibold">{t("sections.work")}</h3>
                {manage ? (
                  <>
                    {linked ? null : (
                      <Row label={t("fields.name")}>
                        <InlineField
                          label={t("fields.name")}
                          value={person.name}
                          placeholder={tc("none")}
                          onSave={(name) => save({ name })}
                        />
                      </Row>
                    )}
                    <Row label={t("fields.roleTitle")}>
                      <InlineField
                        label={t("fields.roleTitle")}
                        value={text(person.roleTitle)}
                        placeholder={tc("none")}
                        onSave={(roleTitle) =>
                          save({ roleTitle: roleTitle || null })
                        }
                      />
                    </Row>
                    <Row label={t("fields.startDate")}>
                      <InlineField
                        label={t("fields.startDate")}
                        type="date"
                        value={text(person.startDate)}
                        display={date(person.startDate)}
                        placeholder={tc("none")}
                        onSave={(startDate) =>
                          save({ startDate: startDate || null })
                        }
                      />
                    </Row>
                    <Row label={t("fields.employmentType")}>
                      <InlineField
                        label={t("fields.employmentType")}
                        value={text(person.employmentType)}
                        placeholder={tc("none")}
                        onSave={(employmentType) =>
                          save({ employmentType: employmentType || null })
                        }
                      />
                    </Row>
                    <Row label={t("fields.location")}>
                      <InlineField
                        label={t("fields.location")}
                        value={text(person.location)}
                        placeholder={tc("none")}
                        onSave={(location) =>
                          save({ location: location || null })
                        }
                      />
                    </Row>
                    <Row label={t("fields.managerId")}>
                      <Select
                        value={person.managerId ?? NONE}
                        disabled={busy}
                        onValueChange={(value) =>
                          void save({
                            managerId: value === NONE ? null : value,
                          })
                        }
                      >
                        <SelectTrigger aria-label={t("fields.managerId")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>
                            {t("fields.noManager")}
                          </SelectItem>
                          {company.people
                            .filter(
                              (candidate) =>
                                candidate.id !== null &&
                                candidate.id !== person.id,
                            )
                            .map((candidate) => (
                              <SelectItem
                                key={candidate.id ?? ""}
                                value={candidate.id ?? ""}
                              >
                                {candidate.name}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </Row>
                    <Row label={t("fields.allowanceDays")}>
                      <InlineField
                        label={t("fields.allowanceDays")}
                        value={
                          person.allowanceDays === null
                            ? ""
                            : String(person.allowanceDays)
                        }
                        placeholder={t("noAllowance")}
                        onSave={(value) =>
                          save({
                            allowanceDays: parseWholeNumber(value) ?? null,
                          })
                        }
                      />
                    </Row>
                    <Row label={t("fields.notes")}>
                      <InlineField
                        label={t("fields.notes")}
                        value={text(person.notes)}
                        placeholder={tc("none")}
                        multiline
                        onSave={(notes) => save({ notes: notes || null })}
                      />
                    </Row>
                  </>
                ) : (
                  <dl className="grid gap-2 text-sm">
                    {(
                      [
                        ["roleTitle", person.roleTitle],
                        ["startDate", date(person.startDate) ?? null],
                        ["employmentType", person.employmentType],
                        ["location", person.location],
                        [
                          "managerId",
                          company.people.find((p) => p.id === person.managerId)
                            ?.name ?? null,
                        ],
                        [
                          "allowanceDays",
                          person.allowanceDays === null
                            ? null
                            : String(person.allowanceDays),
                        ],
                      ] as const
                    ).map(([key, value]) => (
                      <div
                        key={key}
                        className="grid grid-cols-[10rem_1fr] gap-2"
                      >
                        <dt className="text-muted-foreground">
                          {t(`fields.${key}`)}
                        </dt>
                        <dd>{value ?? tc("none")}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>

              <section className="grid gap-3">
                <div>
                  <h3 className="text-sm font-semibold">
                    {t("sections.personal")}
                  </h3>
                  <p className="text-muted-foreground text-xs">
                    {t("personalHint")}
                  </p>
                </div>
                {row ? (
                  <>
                    {(
                      [
                        "email",
                        "phone",
                        "idNumbers",
                        "emergencyContact",
                      ] as const
                    ).map((field) => (
                      <Row key={field} label={t(`fields.${field}`)}>
                        <InlineField
                          label={t(`fields.${field}`)}
                          value={text(row[field])}
                          placeholder={tc("none")}
                          multiline={field === "emergencyContact"}
                          onSave={(value) => save({ [field]: value || null })}
                        />
                      </Row>
                    ))}
                    <Row label={t("fields.dateOfBirth")}>
                      <InlineField
                        label={t("fields.dateOfBirth")}
                        type="date"
                        value={text(row.dateOfBirth)}
                        display={date(row.dateOfBirth)}
                        placeholder={tc("none")}
                        onSave={(dateOfBirth) =>
                          save({ dateOfBirth: dateOfBirth || null })
                        }
                      />
                    </Row>
                  </>
                ) : null}
              </section>

              {canSeePay && row?.compensation ? (
                <CompensationSection
                  person={person}
                  compensation={row.compensation}
                  onSave={(compensation) => save({ compensation })}
                />
              ) : null}

              {manage && !linked ? (
                <Button
                  variant="outline"
                  className="justify-self-start"
                  onClick={() => setRemoving(true)}
                >
                  <Trash2 aria-hidden className="size-4" />
                  {tc("remove")}
                </Button>
              ) : null}
              {manage && linked ? (
                <p className="text-muted-foreground text-xs">
                  {t("leavesWithOrganization")}
                </p>
              ) : null}
            </div>
            <ConfirmRemove
              open={removing}
              title={t("removeTitle", { name: person.name })}
              body={t("removeBody")}
              busy={busy}
              onCancel={() => setRemoving(false)}
              onConfirm={async () => {
                if (!person.id) return;
                await run(() => companyService.removePerson(person.id ?? ""));
                setRemoving(false);
                onClose();
              }}
            />
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

type CompensationChange = NonNullable<
  UpdateCompanyPersonRequest["compensation"]
>;

/** Pay, equity, the earlier terms and the contract. The owner only. */
function CompensationSection({
  person,
  compensation,
  onSave,
}: {
  person: CompanyPerson;
  compensation: CompanyCompensation;
  onSave: (change: CompensationChange) => Promise<void>;
}) {
  const t = useTranslations("App.Company.team");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const organizationId = useCompanyOrganization();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [addingHistory, setAddingHistory] = useState(false);
  const [historyAt, setHistoryAt] = useState("");
  const [historySalary, setHistorySalary] = useState("");
  const [historyEquity, setHistoryEquity] = useState("");
  const [historyNote, setHistoryNote] = useState("");
  const date = (value: string | null) =>
    value
      ? format.dateTime(new Date(`${value}T00:00:00Z`), {
          dateStyle: "medium",
          timeZone: "UTC",
        })
      : undefined;

  async function uploadContract(file: File) {
    if (!organizationId) return;
    setUploading(true);
    try {
      const personId = await ensurePersonId(person);
      const uploaded = await uploadDriveFile(file, {
        scope: "org",
        organizationId,
        folder: `Company/Contracts/${personId}`,
      });
      if (!uploaded.resourceId) throw new Error("no catalog id");
      await onSave({ contractFileId: uploaded.resourceId });
      toast.success(t("compensation.contractUploaded"));
    } catch {
      toast.error(t("compensation.uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="grid gap-3">
      <div>
        <h3 className="text-sm font-semibold">{t("sections.compensation")}</h3>
        <p className="text-muted-foreground text-xs">{t("compensationHint")}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Row label={t("compensation.salary")}>
          <InlineField
            label={t("compensation.salary")}
            value={
              compensation.salary === null ? "" : String(compensation.salary)
            }
            placeholder={tc("none")}
            displayClassName="tabular-nums"
            onSave={(value) =>
              onSave({ salary: parseWholeNumber(value) ?? null })
            }
          />
        </Row>
        <Row label={t("compensation.currency")}>
          <InlineField
            label={t("compensation.currency")}
            value={compensation.currency ?? ""}
            placeholder="USD"
            maxLength={10}
            onSave={(currency) =>
              onSave({ currency: currency.toUpperCase() || null })
            }
          />
        </Row>
        <Row label={t("compensation.equity")}>
          <InlineField
            label={t("compensation.equity")}
            value={compensation.equity ?? ""}
            placeholder={tc("none")}
            onSave={(equity) => onSave({ equity: equity || null })}
          />
        </Row>
        <Row label={t("compensation.lastChangeAt")}>
          <InlineField
            label={t("compensation.lastChangeAt")}
            type="date"
            value={compensation.lastChangeAt ?? ""}
            display={date(compensation.lastChangeAt)}
            placeholder={tc("none")}
            onSave={(lastChangeAt) =>
              onSave({ lastChangeAt: lastChangeAt || null })
            }
          />
        </Row>
      </div>

      <Row label={t("compensation.contract")}>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {compensation.contractFileId ? (
            <Link
              href={`/drive/files/${encodeURIComponent(compensation.contractFileId)}`}
              className="inline-flex items-center gap-1.5 underline-offset-4 hover:underline"
            >
              <FileText aria-hidden className="size-4" />
              {compensation.contractFileName ?? compensation.contractFileId}
            </Link>
          ) : (
            <span className="text-muted-foreground">
              {t("compensation.noContract")}
            </span>
          )}
          <input
            ref={fileInput}
            type="file"
            className="sr-only"
            aria-label={t("compensation.uploadContract")}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void uploadContract(file);
              event.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="outline"
            loading={uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Upload aria-hidden className="size-4" />
            {t("compensation.uploadContract")}
          </Button>
        </div>
      </Row>

      <Row label={t("compensation.history")}>
        {compensation.history.length === 0 ? (
          <span className="text-muted-foreground text-sm">
            {t("compensation.noHistory")}
          </span>
        ) : (
          <ul className="divide-border grid divide-y text-sm">
            {compensation.history.map((entry, index) => (
              <li
                key={`${entry.at}-${index}`}
                className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5"
              >
                <span className="tabular-nums">{date(entry.at)}</span>
                {entry.salary !== null ? (
                  <span className="tabular-nums">
                    {entry.salary} {entry.currency ?? ""}
                  </span>
                ) : null}
                {entry.equity ? <span>{entry.equity}</span> : null}
                {entry.note ? (
                  <span className="text-muted-foreground">{entry.note}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {addingHistory ? (
          <form
            className="grid gap-3 pt-2"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!historyAt) return;
              await onSave({
                history: [
                  {
                    at: historyAt,
                    salary: parseWholeNumber(historySalary) ?? null,
                    currency: compensation.currency,
                    equity: historyEquity.trim() || null,
                    note: historyNote.trim() || null,
                  },
                  ...compensation.history,
                ],
              });
              setAddingHistory(false);
              setHistoryAt("");
              setHistorySalary("");
              setHistoryEquity("");
              setHistoryNote("");
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label={t("compensation.lastChangeAt")}
                type="date"
                value={historyAt}
                onChange={setHistoryAt}
                required
              />
              <Field
                label={t("compensation.salary")}
                value={historySalary}
                onChange={setHistorySalary}
              />
              <Field
                label={t("compensation.equity")}
                value={historyEquity}
                onChange={setHistoryEquity}
              />
              <Field
                label={t("compensation.note")}
                value={historyNote}
                onChange={setHistoryNote}
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit" size="sm">
                {tc("add")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setAddingHistory(false)}
              >
                {tc("cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAddingHistory(true)}
            >
              <Plus aria-hidden className="size-4" />
              {t("compensation.addHistory")}
            </Button>
          </div>
        )}
      </Row>
    </section>
  );
}
