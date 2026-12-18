"use client";

import type {
  AdminAgentDetail,
  AdminAgentMetadataOverrideExample,
  PatchAdminAgentMetadataOverrideBody,
} from "@sokosumi/core-client";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ExpandableMarkdown } from "@/components/expandable-markdown";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteAdminAgentMetadataOverrideAction,
  patchAdminAgentMetadataOverrideAction,
} from "@/lib/actions/admin-agents/action";
import { cn } from "@/lib/utils";

import { AgentImage } from "./agent-registry-badges";

interface AgentMetadataFormProps {
  agentId: string;
  detail: AdminAgentDetail;
}

interface OverrideFormState {
  name: string;
  description: string;
  apiBaseUrl: string;
  image: string;
  authorName: string;
  authorImage: string;
  authorContactEmail: string;
  authorContactOther: string;
  authorOrganization: string;
  legalPrivacyPolicy: string;
  legalDpa: string;
  legalTerms: string;
  legalOther: string;
  tags: string;
  examples: string;
}

type ScalarField = Exclude<keyof OverrideFormState, "tags" | "examples">;

/** URL fields that get a live preview of the image they would resolve to. */
const IMAGE_FIELDS = new Set<ScalarField>(["image", "authorImage"]);

/** Two-column pairs keep the grid even; full-width fields use col-span-2. */
const OVERRIDE_FIELD_LAYOUT: Array<
  | { kind: "full"; field: ScalarField }
  | { kind: "pair"; fields: [ScalarField, ScalarField] }
> = [
  { kind: "full", field: "name" },
  { kind: "full", field: "description" },
  { kind: "pair", fields: ["image", "apiBaseUrl"] },
  { kind: "pair", fields: ["authorName", "authorImage"] },
  { kind: "pair", fields: ["authorContactEmail", "authorContactOther"] },
  { kind: "full", field: "authorOrganization" },
  { kind: "pair", fields: ["legalPrivacyPolicy", "legalDpa"] },
  { kind: "pair", fields: ["legalTerms", "legalOther"] },
];

function toFormState(detail: AdminAgentDetail): OverrideFormState {
  const override = detail.override;
  return {
    name: override?.name ?? "",
    description: override?.description ?? "",
    apiBaseUrl: override?.apiBaseUrl ?? "",
    image: override?.image ?? "",
    authorName: override?.authorName ?? "",
    authorImage: override?.authorImage ?? "",
    authorContactEmail: override?.authorContactEmail ?? "",
    authorContactOther: override?.authorContactOther ?? "",
    authorOrganization: override?.authorOrganization ?? "",
    legalPrivacyPolicy: override?.legalPrivacyPolicy ?? "",
    legalDpa: override?.legalDpa ?? "",
    legalTerms: override?.legalTerms ?? "",
    legalOther: override?.legalOther ?? "",
    tags: override?.tags.join(", ") ?? "",
    examples: (override?.exampleOutputs ?? [])
      .map((example) => `${example.name}|${example.mimeType}|${example.url}`)
      .join("\n"),
  };
}

function parseExamples(
  raw: string,
): AdminAgentMetadataOverrideExample[] | null {
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return [];
  }

  const examples: AdminAgentMetadataOverrideExample[] = [];
  for (const line of lines) {
    // Split on the first two "|" only so URLs may contain "|".
    const firstSep = line.indexOf("|");
    const secondSep = firstSep === -1 ? -1 : line.indexOf("|", firstSep + 1);
    if (firstSep === -1 || secondSep === -1) {
      return null;
    }
    const name = line.slice(0, firstSep).trim();
    const mimeType = line.slice(firstSep + 1, secondSep).trim();
    const url = line.slice(secondSep + 1).trim();
    if (!name || !mimeType || !url) {
      return null;
    }
    examples.push({ name, mimeType, url });
  }
  return examples;
}

function optionalField(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function buildPatchBody(
  form: OverrideFormState,
): PatchAdminAgentMetadataOverrideBody {
  const examples = parseExamples(form.examples);
  return {
    name: optionalField(form.name),
    description: optionalField(form.description),
    apiBaseUrl: optionalField(form.apiBaseUrl),
    image: optionalField(form.image),
    authorName: optionalField(form.authorName),
    authorImage: optionalField(form.authorImage),
    authorContactEmail: optionalField(form.authorContactEmail),
    authorContactOther: optionalField(form.authorContactOther),
    authorOrganization: optionalField(form.authorOrganization),
    legalPrivacyPolicy: optionalField(form.legalPrivacyPolicy),
    legalDpa: optionalField(form.legalDpa),
    legalTerms: optionalField(form.legalTerms),
    legalOther: optionalField(form.legalOther),
    tags: form.tags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    exampleOutputs: examples ?? [],
  };
}

function ResolvedImage({
  src,
  empty,
  round,
}: {
  src: string | null;
  empty: string;
  round?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <AgentImage
        src={src}
        alt=""
        className={cn("size-10", round && "rounded-full")}
      />
      <p className="min-w-0 break-all">{src ?? empty}</p>
    </div>
  );
}

export function AgentMetadataForm({ agentId, detail }: AgentMetadataFormProps) {
  const t = useTranslations("App.Admin.Agents.AgentDetail");
  const tExpand = useTranslations("App.Tasks.Detail");
  const router = useRouter();
  const [form, setForm] = useState(() => toFormState(detail));
  const [resolved, setResolved] = useState(detail.resolved);
  const [hasOverride, setHasOverride] = useState(detail.override !== null);
  const [isPending, startTransition] = useTransition();
  const [pendingAction, setPendingAction] = useState<"save" | "clear" | null>(
    null,
  );
  const [clearOpen, setClearOpen] = useState(false);
  const busyRef = useRef(false);

  function updateField<K extends keyof OverrideFormState>(
    key: K,
    value: OverrideFormState[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function handleSave() {
    if (busyRef.current || isPending) {
      return;
    }
    const examples = parseExamples(form.examples);
    if (examples === null) {
      toast.error(t("examplesInvalid"));
      return;
    }

    busyRef.current = true;
    setPendingAction("save");
    startTransition(async () => {
      try {
        const result = await patchAdminAgentMetadataOverrideAction({
          agentId,
          body: buildPatchBody(form),
        });
        if (!result.ok) {
          toast.error(result.error.message ?? t("saveError"));
          return;
        }
        setForm(toFormState(result.value));
        setResolved(result.value.resolved);
        setHasOverride(result.value.override !== null);
        toast.success(t("saveSuccess"));
        router.refresh();
      } catch {
        toast.error(t("saveError"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function handleClearAll() {
    if (busyRef.current || isPending) {
      return;
    }
    busyRef.current = true;
    setPendingAction("clear");
    startTransition(async () => {
      try {
        const result = await deleteAdminAgentMetadataOverrideAction({
          agentId,
        });
        if (!result.ok) {
          toast.error(result.error.message ?? t("clearError"));
          return;
        }
        setForm(toFormState(result.value));
        setHasOverride(false);
        setResolved(result.value.resolved);
        setClearOpen(false);
        toast.success(t("clearSuccess"));
        router.refresh();
      } catch {
        toast.error(t("clearError"));
      } finally {
        busyRef.current = false;
        setPendingAction(null);
      }
    });
  }

  function renderScalarField(field: ScalarField) {
    return (
      <div key={field} className="space-y-2">
        <Label htmlFor={field}>{t(`fields.${field}`)}</Label>
        {field === "description" ? (
          <Textarea
            id={field}
            value={form[field]}
            onChange={(event) => updateField(field, event.target.value)}
            disabled={isPending}
            rows={4}
          />
        ) : IMAGE_FIELDS.has(field) ? (
          <div className="flex items-center gap-2">
            <AgentImage
              // Preview what the field resolves to: the override, else the
              // registry value.
              src={
                optionalField(form[field]) ??
                detail.registry[field as "image" | "authorImage"]
              }
              alt=""
              className={cn(
                "size-9",
                field === "authorImage" && "rounded-full",
              )}
            />
            <Input
              id={field}
              value={form[field]}
              placeholder={
                detail.registry[field as "image" | "authorImage"] ?? undefined
              }
              onChange={(event) => updateField(field, event.target.value)}
              disabled={isPending}
            />
          </div>
        ) : (
          <Input
            id={field}
            value={form[field]}
            onChange={(event) => updateField(field, event.target.value)}
            disabled={isPending}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">{t("overrideTitle")}</h2>
            <p className="text-muted-foreground text-sm">
              {t("overrideDescription")}
            </p>
          </div>
          <p className="text-muted-foreground text-sm">
            {hasOverride ? t("hasOverride") : t("noOverride")}
          </p>
        </div>

        <div className="space-y-4 rounded-md border p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {OVERRIDE_FIELD_LAYOUT.flatMap((row) => {
              if (row.kind === "full") {
                return [
                  <div key={row.field} className="sm:col-span-2">
                    {renderScalarField(row.field)}
                  </div>,
                ];
              }

              return row.fields.map((field) => renderScalarField(field));
            })}
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="tags">{t("fields.tags")}</Label>
              <Input
                id="tags"
                value={form.tags}
                placeholder={t("fields.tagsPlaceholder")}
                onChange={(event) => updateField("tags", event.target.value)}
                disabled={isPending}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="examples">{t("fields.examples")}</Label>
              <Textarea
                id="examples"
                value={form.examples}
                placeholder={t("fields.examplesPlaceholder")}
                onChange={(event) =>
                  updateField("examples", event.target.value)
                }
                disabled={isPending}
                rows={4}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-3 border-t pt-4">
            <Button
              onClick={handleSave}
              loading={pendingAction === "save"}
              disabled={isPending && pendingAction !== "save"}
            >
              {t("save")}
            </Button>
            <AlertDialog
              open={clearOpen}
              onOpenChange={(nextOpen) => {
                if (busyRef.current || isPending) return;
                setClearOpen(nextOpen);
              }}
            >
              <AlertDialogTrigger asChild disabled={isPending || !hasOverride}>
                <Button
                  variant="outline"
                  loading={pendingAction === "clear"}
                  disabled={
                    !hasOverride || (isPending && pendingAction !== "clear")
                  }
                >
                  {t("clearAll")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("clearConfirm.title")}</AlertDialogTitle>
                  <AlertDialogDescription>
                    {t("clearConfirm.description")}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={isPending}>
                    {t("clearConfirm.cancel")}
                  </AlertDialogCancel>
                  <AlertDialogAction
                    loading={pendingAction === "clear"}
                    onClick={(event) => {
                      event.preventDefault();
                      handleClearAll();
                    }}
                    className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
                  >
                    {t("clearConfirm.confirm")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("resolvedTitle")}</h2>
        <div className="grid gap-4 rounded-md border p-4 text-sm sm:grid-cols-2">
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.name")}</p>
            <p>{resolved.name}</p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.apiBaseUrl")}</p>
            <p className="break-all">{resolved.apiBaseUrl}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <p className="text-muted-foreground">{t("fields.description")}</p>
            {resolved.description ? (
              <ExpandableMarkdown
                content={resolved.description}
                className="text-foreground"
                expandLabel={tExpand("expand")}
                collapseLabel={tExpand("collapse")}
                fadeClassName="to-background"
              />
            ) : (
              <p>{t("emptyValue")}</p>
            )}
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.image")}</p>
            <ResolvedImage src={resolved.image} empty={t("emptyValue")} />
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.tags")}</p>
            <p>
              {resolved.tags.length > 0
                ? resolved.tags.join(", ")
                : t("emptyValue")}
            </p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <p className="text-muted-foreground">{t("fields.examples")}</p>
            <p className="whitespace-pre-wrap break-all">
              {resolved.exampleOutputs.length > 0
                ? resolved.exampleOutputs
                    .map(
                      (example) =>
                        `${example.name}|${example.mimeType}|${example.url}`,
                    )
                    .join("\n")
                : t("emptyValue")}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.authorName")}</p>
            <p>{resolved.authorName ?? t("emptyValue")}</p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.authorImage")}</p>
            <ResolvedImage
              src={resolved.authorImage}
              empty={t("emptyValue")}
              round
            />
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">
              {t("fields.authorContactEmail")}
            </p>
            <p className="break-all">
              {resolved.authorContactEmail ?? t("emptyValue")}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">
              {t("fields.authorContactOther")}
            </p>
            <p>{resolved.authorContactOther ?? t("emptyValue")}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <p className="text-muted-foreground">
              {t("fields.authorOrganization")}
            </p>
            <p>{resolved.authorOrganization ?? t("emptyValue")}</p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">
              {t("fields.legalPrivacyPolicy")}
            </p>
            <p className="break-all">
              {resolved.legalPrivacyPolicy ?? t("emptyValue")}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.legalDpa")}</p>
            <p className="break-all">{resolved.legalDpa ?? t("emptyValue")}</p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.legalTerms")}</p>
            <p className="break-all">
              {resolved.legalTerms ?? t("emptyValue")}
            </p>
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground">{t("fields.legalOther")}</p>
            <p className="break-all">
              {resolved.legalOther ?? t("emptyValue")}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
