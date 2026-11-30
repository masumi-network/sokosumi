"use client";
import type { Company } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  type CompanyDraft,
  companyFromDraft,
  SECTIONS,
  toDraft,
} from "@/app/drive/data-rooms/[id]/data-room-company";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { HOLDER_ITEM_CLASS } from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { parseWholeNumber } from "../company-view";
import { useCompanyWrite } from "../use-company";
import { Field } from "./field";

const EMAIL_FIELDS = new Set<string>(["contactEmail", "eu.email", "uk.email"]);

/** The company's profile: the legal details every data room shows, plus how it trades. */
export function ProfilePanel({ company }: { company: Company }) {
  const t = useTranslations("App.Company.profile");
  const idPrefix = useId();
  const { run, busy } = useCompanyWrite();
  const { profile, source } = company.profile;
  const [draft, setDraft] = useState<CompanyDraft>(() =>
    toDraft(profile?.legal ?? null),
  );
  const [tradingName, setTradingName] = useState(profile?.tradingName ?? "");
  const [headcount, setHeadcount] = useState(
    profile?.headcount === null || profile?.headcount === undefined
      ? ""
      : String(profile.headcount),
  );
  const [description, setDescription] = useState(profile?.description ?? "");
  const [error, setError] = useState("");

  function set(field: keyof CompanyDraft, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
  }

  return (
    <form
      className={cn(HOLDER_ITEM_CLASS, "grid gap-6 p-4")}
      onSubmit={async (event) => {
        event.preventDefault();
        const legal = companyFromDraft(
          draft,
          profile?.legal.formationPath ?? null,
        );
        if (!legal) {
          setError(t("legalNameRequired"));
          return;
        }
        setError("");
        const saved = await run(() =>
          companyService.putProfile({
            legal,
            tradingName: tradingName.trim() || null,
            headcount: parseWholeNumber(headcount) ?? null,
            description: description.trim() || null,
          }),
        );
        if (saved) toast.success(t("saved"));
      }}
    >
      <p className="text-muted-foreground text-sm">{t("intro")}</p>
      {source === "room" ? (
        <Alert>
          <AlertDescription>{t("draftFromRoom")}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <fieldset className="grid gap-4">
        <legend className="mb-3 text-sm font-medium">
          {t("sections.basics")}
        </legend>
        <Field
          label={t("fields.tradingName")}
          value={tradingName}
          onChange={setTradingName}
        />
        <Field
          label={t("fields.headcount")}
          value={headcount}
          onChange={setHeadcount}
          type="number"
        />
        <Field
          label={t("fields.description")}
          value={description}
          onChange={setDescription}
          multiline
        />
      </fieldset>
      {SECTIONS.map((section) => (
        <fieldset key={section.title} className="grid gap-4">
          <legend className="mb-3 text-sm font-medium">
            {t(
              `sections.${section.title === "company" ? "legal" : section.title}`,
            )}
          </legend>
          {section.fields.map(([field, multiline]) => {
            const id = `${idPrefix}-${field}`;
            const Control = multiline ? Textarea : Input;
            return (
              <div key={field} className="grid gap-1.5">
                <Label htmlFor={id}>{t(`fields.${field}`)}</Label>
                <Control
                  id={id}
                  rows={multiline ? 3 : undefined}
                  type={EMAIL_FIELDS.has(field) ? "email" : undefined}
                  required={field === "legalName"}
                  value={draft[field]}
                  onChange={(event) => set(field, event.target.value)}
                />
              </div>
            );
          })}
        </fieldset>
      ))}
      <Button type="submit" className="justify-self-start" loading={busy}>
        {t("save")}
      </Button>
    </form>
  );
}
