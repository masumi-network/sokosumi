"use client";
import type { Company } from "@sokosumi/core-client";
import { Pencil, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useState } from "react";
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
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { companyService } from "@/lib/services/company.client";
import { cn } from "@/lib/utils";
import { parseWholeNumber, profileCompleteness } from "../company-view";
import { useCompany, useCompanyWrite } from "../use-company";
import { Field } from "./field";

const EMAIL_FIELDS = new Set<string>(["contactEmail", "eu.email", "uk.email"]);
type Basics = { tradingName: string; headcount: string; description: string };
type SectionKey = "basics" | (typeof SECTIONS)[number]["title"];

/** The legal sections as the room's form knows them; "company" reads as "Legal entity" here. */
function sectionLabel(section: SectionKey): string {
  return section === "company" ? "legal" : section;
}

/**
 * The company's profile, read first: a summary, then one card per section
 * with its facts. Each card edits in a sheet, so the page never turns into
 * one long form.
 */
export function ProfilePanel({
  company: initialData,
  organization,
}: {
  company: Company;
  /** The workspace's name, logo and DESIGN.md, rendered by the page. */
  organization?: ReactNode;
}) {
  const t = useTranslations("App.Company.profile");
  const company = useCompany(initialData).data ?? initialData;
  const { profile, source } = company.profile;
  const draft = toDraft(profile?.legal ?? null);
  const basics: Basics = {
    tradingName: profile?.tradingName ?? "",
    headcount:
      profile?.headcount === null || profile?.headcount === undefined
        ? ""
        : String(profile.headcount),
    description: profile?.description ?? "",
  };
  const completeness = profileCompleteness(profile);
  const [editing, setEditing] = useState<SectionKey | null>(null);
  const filledIn = (section: (typeof SECTIONS)[number]) =>
    section.fields.filter(([field]) => draft[field].trim());

  return (
    // One column that may shrink: a wide card must not push the page past a phone's edge.
    <div className="grid grid-cols-1 gap-4">
      {organization}
      <div className={cn(HOLDER_CLASS, "p-3")}>
        <div
          className={cn(
            HOLDER_ITEM_CLASS,
            "grid gap-4 p-4 md:grid-cols-[1fr_auto]",
          )}
        >
          <div className="min-w-0">
            <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
              {t("summary.legalName")}
            </p>
            <h3 className="truncate text-2xl font-semibold tracking-tight">
              {draft.legalName || t("summary.noName")}
            </h3>
            <p className="text-muted-foreground text-sm">
              {[
                basics.tradingName && basics.tradingName !== draft.legalName
                  ? t("summary.tradingAs", { name: basics.tradingName })
                  : null,
                draft.legalForm,
                draft.jurisdiction,
                basics.headcount
                  ? t("summary.headcount", { count: Number(basics.headcount) })
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {basics.description ? (
              <p className="mt-3 max-w-prose text-sm text-pretty">
                {basics.description}
              </p>
            ) : null}
            {source === "room" ? (
              <p className="text-muted-foreground mt-3 text-xs">
                {t("draftFromRoom")}
              </p>
            ) : null}
          </div>
          {/* Capped, so a long "Missing" list wraps here instead of squeezing the name to nothing. */}
          <div className="flex flex-col items-start gap-3 md:max-w-xs md:items-end">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing("basics")}
            >
              <Pencil aria-hidden className="size-4" />
              {t("summary.edit")}
            </Button>
            <div className="text-right text-xs">
              <p className="tabular-nums">
                {t("summary.completeness", {
                  filled: completeness.filled,
                  total: completeness.total,
                })}
              </p>
              <div
                className="bg-quinary mt-1 h-1 w-40 overflow-hidden rounded-full"
                aria-hidden
              >
                <div
                  className="bg-foreground h-full rounded-full"
                  style={{
                    width: `${Math.round((completeness.filled / completeness.total) * 100)}%`,
                  }}
                />
              </div>
              {completeness.missing.length > 0 ? (
                <p className="text-muted-foreground mt-1">
                  {t("summary.missing", {
                    facts: completeness.missing
                      .map((fact) => t(`fields.${fact}`))
                      .join(", "),
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className={cn(HOLDER_CLASS, "grid gap-2 md:grid-cols-2")}>
        {SECTIONS.map((section) => {
          const filled = filledIn(section);
          return (
            <section
              key={section.title}
              className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-3 p-4")}
            >
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 text-sm font-semibold">
                  {t(`sections.${sectionLabel(section.title)}`)}
                </h3>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing(section.title)}
                >
                  {filled.length === 0 ? (
                    <Plus aria-hidden className="size-4" />
                  ) : (
                    <Pencil aria-hidden className="size-4" />
                  )}
                  {filled.length === 0 ? t("summary.add") : t("summary.edit")}
                </Button>
              </div>
              {filled.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t("summary.sectionEmpty")}
                </p>
              ) : (
                <dl className="divide-border grid divide-y text-sm">
                  {filled.map(([field]) => (
                    <div
                      key={field}
                      className="grid gap-0.5 py-2 first:pt-0 last:pb-0 sm:grid-cols-[10rem_1fr] sm:gap-3"
                    >
                      <dt className="text-muted-foreground">
                        {t(`fields.${field}`)}
                      </dt>
                      <dd className="min-w-0 break-words whitespace-pre-line">
                        {draft[field]}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          );
        })}
      </div>

      {editing ? (
        <SectionSheet
          section={editing}
          draft={draft}
          basics={basics}
          formationPath={profile?.legal.formationPath ?? null}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

/** One section's fields; saving writes the whole profile, as Core takes it. */
function SectionSheet({
  section,
  draft: initialDraft,
  basics: initialBasics,
  formationPath,
  onClose,
}: {
  section: SectionKey;
  draft: CompanyDraft;
  basics: Basics;
  formationPath: string | null;
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.profile");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const [draft, setDraft] = useState(initialDraft);
  const [basics, setBasics] = useState(initialBasics);
  const [error, setError] = useState("");
  const fields = SECTIONS.find((candidate) => candidate.title === section);
  // Core saves the profile whole and needs a legal name, so a sheet without
  // that field asks for it until the profile has one.
  const askLegalName =
    !initialDraft.legalName.trim() &&
    !fields?.fields.some(([field]) => field === "legalName");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const legal = companyFromDraft(draft, formationPath);
    if (!legal) {
      setError(t("legalNameRequired"));
      return;
    }
    const saved = await run(() =>
      companyService.putProfile({
        legal,
        tradingName: basics.tradingName.trim() || null,
        headcount: parseWholeNumber(basics.headcount) ?? null,
        description: basics.description.trim() || null,
      }),
    );
    if (saved) {
      toast.success(t("saved"));
      onClose();
    }
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md">
        <form onSubmit={handleSubmit} className="flex flex-1 flex-col">
          <SheetHeader>
            <SheetTitle>{t(`sections.${sectionLabel(section)}`)}</SheetTitle>
            <SheetDescription>{t("intro")}</SheetDescription>
          </SheetHeader>
          <div className="grid flex-1 gap-4 p-4">
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            {askLegalName ? (
              <Field
                label={t("fields.legalName")}
                value={draft.legalName}
                required
                onChange={(legalName) =>
                  setDraft((previous) => ({ ...previous, legalName }))
                }
              />
            ) : null}
            {section === "basics" ? (
              <>
                <Field
                  label={t("fields.tradingName")}
                  value={basics.tradingName}
                  onChange={(tradingName) =>
                    setBasics((previous) => ({ ...previous, tradingName }))
                  }
                />
                <Field
                  label={t("fields.headcount")}
                  type="number"
                  value={basics.headcount}
                  onChange={(headcount) =>
                    setBasics((previous) => ({ ...previous, headcount }))
                  }
                />
                <Field
                  label={t("fields.description")}
                  multiline
                  value={basics.description}
                  onChange={(description) =>
                    setBasics((previous) => ({ ...previous, description }))
                  }
                />
              </>
            ) : (
              fields?.fields.map(([field, multiline]) => (
                <Field
                  key={field}
                  label={t(`fields.${field}`)}
                  value={draft[field]}
                  multiline={multiline}
                  type={EMAIL_FIELDS.has(field) ? "email" : "text"}
                  required={field === "legalName"}
                  onChange={(value) =>
                    setDraft((previous) => ({ ...previous, [field]: value }))
                  }
                />
              ))
            )}
          </div>
          <div className="flex justify-end gap-2 border-t p-4">
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={busy}>
              {tc("save")}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
