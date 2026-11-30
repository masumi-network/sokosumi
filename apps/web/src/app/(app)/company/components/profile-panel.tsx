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
} from "@/app/company/data-rooms/[id]/data-room-company";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { parseWholeNumber } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { Field } from "./field";

const EMAIL_FIELDS = new Set<string>(["contactEmail", "eu.email", "uk.email"]);

/** The company's profile: how it trades, and the legal details every data room shows. */
export function ProfilePanel({ company: initialData }: { company: Company }) {
  const t = useTranslations("App.Company.profile");
  const idPrefix = useId();
  const { run, busy } = useCompanyWrite();
  const company = useCompany(initialData).data ?? initialData;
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
      className={cn(HOLDER_CLASS, "grid gap-3 p-3 xl:grid-cols-2")}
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
      {source === "room" ? (
        <p className="text-muted-foreground px-1 text-sm xl:col-span-2">
          {t("draftFromRoom")}
        </p>
      ) : null}
      {error ? (
        <Alert variant="destructive" className="xl:col-span-2">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>{t("sections.basics")}</CardTitle>
          <CardDescription>{t("sections.basicsHint")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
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
        </CardContent>
      </Card>
      {SECTIONS.map((section) => (
        <Card key={section.title}>
          <CardHeader>
            <CardTitle>
              {t(
                `sections.${section.title === "company" ? "legal" : section.title}`,
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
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
          </CardContent>
        </Card>
      ))}
      <div className="xl:col-span-2">
        <Button type="submit" loading={busy}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
