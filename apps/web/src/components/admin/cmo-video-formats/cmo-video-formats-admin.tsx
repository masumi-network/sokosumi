"use client";

import {
  type AdminCmoVideoFormat,
  CmoVideoFormatKind,
  CmoVideoFormatStatus,
} from "@sokosumi/core-client";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useId, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useInterval } from "@/hooks/effects/use-interval";
import {
  createAdminCmoVideoFormatAction,
  deleteAdminCmoVideoFormatAction,
  retryAdminCmoVideoFormatAction,
  updateAdminCmoVideoFormatAction,
} from "@/lib/actions/admin-cmo-video-formats/action";
import { cn } from "@/lib/utils";

const KINDS = Object.values(CmoVideoFormatKind);
const POLL_MS = 4_000;

type Kind = (typeof KINDS)[number];
type RowAction = "retry" | "delete" | "update";

interface CmoVideoFormatsAdminProps {
  formats: AdminCmoVideoFormat[];
}

function statusVariant(status: AdminCmoVideoFormat["status"]) {
  if (status === CmoVideoFormatStatus.READY) return "secondary" as const;
  if (status === CmoVideoFormatStatus.FAILED) return "destructive" as const;
  return "muted" as const;
}

function toggled(kinds: readonly Kind[], kind: Kind, on: boolean): Kind[] {
  return on
    ? [...new Set([...kinds, kind])]
    : kinds.filter((item) => item !== kind);
}

export function CmoVideoFormatsAdmin({ formats }: CmoVideoFormatsAdminProps) {
  const t = useTranslations("App.Admin.CmoVideoFormats");
  const formatter = useFormatter();
  const router = useRouter();
  const fieldId = useId();
  const [url, setUrl] = useState("");
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [needsPresenter, setNeedsPresenter] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<{
    id: string;
    action: RowAction;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminCmoVideoFormat | null>(
    null,
  );
  const [isPending, startTransition] = useTransition();
  const [isRefreshing, startRefresh] = useTransition();

  const analyzing = formats.some(
    (format) => format.status === CmoVideoFormatStatus.ANALYZING,
  );
  useInterval(
    () => {
      if (document.visibilityState !== "visible") return;
      startRefresh(() => router.refresh());
    },
    analyzing && !isRefreshing ? POLL_MS : null,
  );

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || url.trim().length === 0) return;
    const knownIds = new Set(formats.map((format) => format.id));
    startTransition(async () => {
      const result = await createAdminCmoVideoFormatAction({
        input: { url: url.trim(), kinds, needsPresenter },
      });
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error.message,
        });
        return;
      }
      toast.success(
        knownIds.has(result.value.id)
          ? t("Toasts.alreadyAdded")
          : t("Toasts.added"),
      );
      setUrl("");
      setKinds([]);
      setNeedsPresenter(false);
    });
  }

  function runRowAction(
    format: AdminCmoVideoFormat,
    action: RowAction,
    run: () => Promise<{
      ok: boolean;
      error?: { message?: string | null };
    }>,
    success: string,
  ) {
    if (isPending) return;
    setPending({ id: format.id, action });
    startTransition(async () => {
      const result = await run();
      setPending(null);
      if (!result.ok) {
        toast.error(t("Toasts.actionFailed"), {
          description: result.error?.message ?? undefined,
        });
        return;
      }
      toast.success(success);
      if (action === "delete") setDeleteTarget(null);
    });
  }

  function update(
    format: AdminCmoVideoFormat,
    patch: {
      title?: string;
      kinds?: Kind[];
      needsPresenter?: boolean;
      enabled?: boolean;
    },
  ) {
    runRowAction(
      format,
      "update",
      () =>
        updateAdminCmoVideoFormatAction({ input: { id: format.id, ...patch } }),
      t("Toasts.updated"),
    );
  }

  function toggleExpanded(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const isRowPending = (id: string, action: RowAction) =>
    isPending && pending?.id === id && pending.action === action;

  return (
    <>
      <section className={HOLDER_CLASS}>
        <form
          onSubmit={handleAdd}
          className={cn(HOLDER_ITEM_CLASS, "space-y-4 p-4")}
        >
          <div className="space-y-1">
            <h2 className="text-base font-semibold">{t("Form.title")}</h2>
            <p className="text-muted-foreground text-sm">
              {t("Form.description")}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-64 flex-1 space-y-1.5">
              <Label htmlFor={`${fieldId}-url`}>{t("Form.url")}</Label>
              <Input
                id={`${fieldId}-url`}
                type="url"
                inputMode="url"
                autoComplete="off"
                required
                value={url}
                placeholder={t("Form.urlPlaceholder")}
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <Button
              type="submit"
              loading={isPending && pending === null}
              disabled={isPending || url.trim().length === 0}
            >
              <Plus className="size-4" />
              {t("Form.submit")}
            </Button>
          </div>
          <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <legend className="mb-2 text-sm font-medium">
              {t("Form.kinds")}
            </legend>
            {KINDS.map((kind) => (
              <div key={kind} className="flex items-center gap-2">
                <Checkbox
                  id={`${fieldId}-kind-${kind}`}
                  checked={kinds.includes(kind)}
                  onCheckedChange={(checked) =>
                    setKinds((current) =>
                      toggled(current, kind, checked === true),
                    )
                  }
                />
                <Label htmlFor={`${fieldId}-kind-${kind}`}>
                  {t(`Kinds.${kind}`)}
                </Label>
              </div>
            ))}
          </fieldset>
          <div className="flex items-center gap-2">
            <Switch
              id={`${fieldId}-presenter`}
              checked={needsPresenter}
              onCheckedChange={setNeedsPresenter}
            />
            <Label htmlFor={`${fieldId}-presenter`}>
              {t("Form.needsPresenter")}
            </Label>
          </div>
        </form>
      </section>

      <section className={HOLDER_CLASS}>
        <div className={cn(HOLDER_ITEM_CLASS, "overflow-x-auto")}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Table.format")}</TableHead>
                <TableHead>{t("Table.kinds")}</TableHead>
                <TableHead>{t("Table.aspect")}</TableHead>
                <TableHead>{t("Table.length")}</TableHead>
                <TableHead>{t("Table.cuts")}</TableHead>
                <TableHead>{t("Table.status")}</TableHead>
                <TableHead>{t("Table.enabled")}</TableHead>
                <TableHead className="text-right">
                  {t("Table.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {formats.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={8}
                    className="text-muted-foreground py-8 text-center text-sm"
                  >
                    {t("Table.empty")}
                  </TableCell>
                </TableRow>
              ) : (
                formats.flatMap((format) => {
                  const isOpen = expanded.has(format.id);
                  const rows = [
                    <TableRow key={format.id}>
                      <TableCell className="max-w-80 whitespace-normal">
                        <button
                          type="button"
                          className="flex min-w-0 items-start gap-1 text-left"
                          aria-expanded={isOpen}
                          onClick={() => toggleExpanded(format.id)}
                        >
                          {isOpen ? (
                            <ChevronDown className="mt-0.5 size-4 shrink-0" />
                          ) : (
                            <ChevronRight className="mt-0.5 size-4 shrink-0" />
                          )}
                          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                            {format.title || format.sourceUrl}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {format.kinds.length > 0 ? (
                            format.kinds.map((kind) => (
                              <Badge key={kind} variant="outline">
                                {t(`Kinds.${kind}`)}
                              </Badge>
                            ))
                          ) : (
                            <span className="text-muted-foreground text-xs">
                              {t("Table.noKinds")}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {format.aspectRatio ?? "-"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {format.durationSec === null
                          ? "-"
                          : t("Table.seconds", {
                              seconds: formatter.number(format.durationSec, {
                                maximumFractionDigits: 1,
                              }),
                            })}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {format.cutTimes === null
                          ? "-"
                          : formatter.number(format.cutTimes.length)}
                      </TableCell>
                      <TableCell>
                        <div className="space-y-1">
                          <Badge variant={statusVariant(format.status)}>
                            {t(`Statuses.${format.status}`)}
                          </Badge>
                          {format.status === CmoVideoFormatStatus.FAILED &&
                          format.error ? (
                            <p className="text-muted-foreground max-w-60 text-xs">
                              {format.error}
                            </p>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={format.enabled}
                          disabled={isPending}
                          aria-label={t("Table.enabledLabel", {
                            title: format.title || format.sourceUrl,
                          })}
                          onCheckedChange={(enabled) =>
                            update(format, { enabled })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          {format.status === CmoVideoFormatStatus.FAILED ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              loading={isRowPending(format.id, "retry")}
                              disabled={
                                isPending && !isRowPending(format.id, "retry")
                              }
                              onClick={() =>
                                runRowAction(
                                  format,
                                  "retry",
                                  () =>
                                    retryAdminCmoVideoFormatAction({
                                      input: { id: format.id },
                                    }),
                                  t("Toasts.retried"),
                                )
                              }
                            >
                              <RotateCcw className="size-4" />
                              {t("Actions.retry")}
                            </Button>
                          ) : null}
                          <Button
                            asChild
                            size="icon"
                            variant="ghost"
                            className="size-10 md:size-8"
                          >
                            <a
                              href={format.sourceUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              aria-label={t("Actions.openSource")}
                            >
                              <ExternalLink className="size-4" />
                            </a>
                          </Button>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="size-10 md:size-8"
                            disabled={isPending}
                            aria-label={t("Actions.delete")}
                            onClick={() => setDeleteTarget(format)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>,
                  ];
                  if (isOpen)
                    rows.push(
                      <TableRow key={`${format.id}-details`}>
                        <TableCell
                          colSpan={8}
                          className="bg-muted whitespace-normal"
                        >
                          <FormatDetails
                            key={format.title}
                            format={format}
                            disabled={isPending}
                            onUpdate={(patch) => update(format, patch)}
                          />
                        </TableCell>
                      </TableRow>,
                    );
                  return rows;
                })
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !isPending) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("DeleteConfirm.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("DeleteConfirm.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>
              {t("DeleteConfirm.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={isPending && pending?.action === "delete"}
              className="bg-semantic-destructive-solid text-semantic-destructive-foreground hover:bg-destructive-hover"
              onClick={(event) => {
                event.preventDefault();
                const target = deleteTarget;
                if (!target) return;
                runRowAction(
                  target,
                  "delete",
                  () =>
                    deleteAdminCmoVideoFormatAction({
                      input: { id: target.id },
                    }),
                  t("Toasts.deleted"),
                );
              }}
            >
              {t("DeleteConfirm.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface FormatDetailsProps {
  format: AdminCmoVideoFormat;
  disabled: boolean;
  onUpdate: (patch: {
    title?: string;
    kinds?: Kind[];
    needsPresenter?: boolean;
  }) => void;
}

function FormatDetails({ format, disabled, onUpdate }: FormatDetailsProps) {
  const t = useTranslations("App.Admin.CmoVideoFormats");
  const fieldId = useId();
  const [title, setTitle] = useState(format.title);

  return (
    <div className="grid gap-4 py-2 md:grid-cols-2">
      <div className="min-w-0 space-y-3">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const next = title.trim();
            if (next.length > 0 && next !== format.title)
              onUpdate({ title: next });
          }}
        >
          <div className="flex-1 space-y-1.5">
            <Label htmlFor={`${fieldId}-title`}>{t("Details.title")}</Label>
            <Input
              id={`${fieldId}-title`}
              value={title}
              maxLength={120}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={
              disabled ||
              title.trim().length === 0 ||
              title.trim() === format.title
            }
          >
            {t("Details.saveTitle")}
          </Button>
        </form>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <legend className="mb-2 text-sm font-medium">
            {t("Form.kinds")}
          </legend>
          {KINDS.map((kind) => (
            <div key={kind} className="flex items-center gap-2">
              <Checkbox
                id={`${fieldId}-kind-${kind}`}
                checked={format.kinds.includes(kind)}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onUpdate({
                    kinds: toggled(format.kinds, kind, checked === true),
                  })
                }
              />
              <Label htmlFor={`${fieldId}-kind-${kind}`}>
                {t(`Kinds.${kind}`)}
              </Label>
            </div>
          ))}
        </fieldset>
        <div className="flex items-center gap-2">
          <Switch
            id={`${fieldId}-presenter`}
            checked={format.needsPresenter}
            disabled={disabled}
            onCheckedChange={(needsPresenter) => onUpdate({ needsPresenter })}
          />
          <Label htmlFor={`${fieldId}-presenter`}>
            {t("Form.needsPresenter")}
          </Label>
        </div>
      </div>
      <div className="min-w-0 space-y-3 text-sm">
        {format.card ? (
          <div className="space-y-1">
            <h3 className="font-medium">{t("Details.format")}</h3>
            <p>{format.card.summary}</p>
            <p className="text-muted-foreground">
              {t("Details.beats", { count: format.card.beats.length })}
            </p>
            {format.card.constants.length > 0 ? (
              <ul className="text-muted-foreground list-disc pl-5">
                {format.card.constants.map((constant) => (
                  <li key={constant}>{constant}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <p className="text-muted-foreground">{t("Details.noCard")}</p>
        )}
        {format.soundCard ? (
          <div className="space-y-1">
            <h3 className="font-medium">
              {t("Details.sound", { bpm: Math.round(format.soundCard.bpm) })}
            </h3>
            <p>{format.soundCard.summary}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
