"use client";
import type {
  Company,
  CompanyDocument,
  CompanyDocumentKind,
  CompanyRound,
  CompanyRoundStatus,
} from "@sokosumi/core-client";
import {
  ArrowUpRight,
  FileText,
  Landmark,
  Link2,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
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
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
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
import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";
import { parseWholeNumber } from "../company-view";
import {
  useCompany,
  useCompanyOrganization,
  useCompanyWrite,
} from "../use-company";
import { CompanyPage } from "./company-page";
import { ConfirmRemove } from "./confirm-remove";
import { Field } from "./field";

const STATUSES: CompanyRoundStatus[] = ["PLANNED", "OPEN", "CLOSED"];
const KINDS: CompanyDocumentKind[] = [
  "DECK",
  "DATA_ROOM_LINK",
  "TEMPLATE",
  "OTHER",
];
const NO_ROOM = "none";
const ROW = "flex min-h-14 items-center gap-3 px-3 py-2";

function usd(format: ReturnType<typeof useFormatter>, value: number | null) {
  return value === null
    ? null
    : format.number(value, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      });
}

function PanelHeading({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 px-1 pt-1">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {detail ? (
          <p className="text-muted-foreground text-xs">{detail}</p>
        ) : null}
      </div>
      {action}
    </div>
  );
}

/** The round and its documents. The pipeline itself is the Fundraising board. */
export function FundraisingPanel({
  company: initialData,
}: {
  company: Company;
}) {
  const company = useCompany(initialData).data ?? initialData;
  const t = useTranslations("App.Company.fundraising");
  const tc = useTranslations("App.Company");
  const format = useFormatter();
  const { run, busy } = useCompanyWrite();
  const [roundDialog, setRoundDialog] = useState<
    { kind: "add" } | { kind: "edit"; round: CompanyRound } | null
  >(null);
  const [removeRound, setRemoveRound] = useState<CompanyRound | null>(null);
  const [addingDocument, setAddingDocument] = useState(false);
  const [removeDocument, setRemoveDocument] = useState<CompanyDocument | null>(
    null,
  );
  const date = (value: string | null) =>
    value
      ? format.dateTime(new Date(`${value}T00:00:00Z`), {
          dateStyle: "medium",
          timeZone: "UTC",
        })
      : null;
  const roomTitle = (id: string | null) =>
    company.rooms.find((room) => room.id === id)?.title ?? null;
  const committed =
    company.committedUsd === null
      ? undefined
      : t("committedLine", { amount: usd(format, company.committedUsd) ?? "" });

  return (
    <CompanyPage
      title={tc("tabs.fundraising")}
      description={committed ?? t("intro")}
      actions={
        company.fundraisingEnabled ? (
          <Button asChild size="sm" variant="outline">
            <Link href="/fundraising">
              {t("openBoard")}
              <ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </Button>
        ) : undefined
      }
    >
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        <PanelHeading
          title={t("roundsTitle")}
          detail={committed ? t("committedHint") : undefined}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRoundDialog({ kind: "add" })}
            >
              <Plus aria-hidden className="size-4" />
              {t("addRound")}
            </Button>
          }
        />
        {company.rounds.length === 0 ? (
          <EmptyState
            icon={Landmark}
            title={t("emptyRoundsTitle")}
            description={t("emptyRounds")}
            className="py-8"
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {company.rounds.map((round) => (
              <li key={round.id} className={cn(HOLDER_ITEM_CLASS, ROW)}>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    {round.name}
                  </span>
                  <span className="text-muted-foreground truncate text-xs">
                    {[
                      t(`statuses.${round.status}`),
                      round.instrument,
                      round.closeDate
                        ? t("closes", { date: date(round.closeDate) ?? "" })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end text-xs tabular-nums">
                  {round.targetUsd !== null ? (
                    <span>
                      {t("targetLine", {
                        amount: usd(format, round.targetUsd) ?? "",
                      })}
                    </span>
                  ) : null}
                  {round.preMoneyUsd !== null ? (
                    <span className="text-muted-foreground">
                      {t("preMoneyLine", {
                        amount: usd(format, round.preMoneyUsd) ?? "",
                      })}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("editRound")}
                    onClick={() => setRoundDialog({ kind: "edit", round })}
                  >
                    <Pencil aria-hidden className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t("removeRoundTitle", { name: round.name })}
                    onClick={() => setRemoveRound(round)}
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        <PanelHeading
          title={t("documentsTitle")}
          detail={t("documentsHint")}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAddingDocument(true)}
            >
              <Plus aria-hidden className="size-4" />
              {t("addDocument")}
            </Button>
          }
        />
        {company.documents.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={t("emptyDocumentsTitle")}
            description={t("emptyDocuments")}
            className="py-8"
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {company.documents.map((document) => (
              <li key={document.id} className={cn(HOLDER_ITEM_CLASS, ROW)}>
                <span className="bg-quinary text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                  {document.fileId ? (
                    <FileText aria-hidden className="size-4" />
                  ) : (
                    <Link2 aria-hidden className="size-4" />
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    {document.title}
                  </span>
                  <span className="text-muted-foreground truncate text-xs">
                    {t(`kinds.${document.kind}`)} ·{" "}
                    {document.fileId ? (
                      <Link
                        href={`/drive/files/${encodeURIComponent(document.fileId)}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {document.fileName ?? document.fileId}
                      </Link>
                    ) : document.url ? (
                      <a
                        href={document.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline-offset-4 hover:underline"
                      >
                        {document.url}
                      </a>
                    ) : null}
                  </span>
                </span>
                {document.fileId ? (
                  <Select
                    value={document.dataRoomId ?? NO_ROOM}
                    disabled={busy}
                    onValueChange={(value) =>
                      void run(() =>
                        companyService.updateDocument(document.id, {
                          dataRoomId: value === NO_ROOM ? null : value,
                        }),
                      )
                    }
                  >
                    <SelectTrigger
                      aria-label={t("documentFields.dataRoomId")}
                      size="sm"
                      className="w-44 max-w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_ROOM}>{t("notShared")}</SelectItem>
                      {company.rooms.map((room) => (
                        <SelectItem key={room.id} value={room.id}>
                          {room.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="text-muted-foreground hidden text-xs sm:inline">
                    {roomTitle(document.dataRoomId) ?? t("notShared")}
                  </span>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("removeDocumentTitle", {
                    title: document.title,
                  })}
                  onClick={() => setRemoveDocument(document)}
                >
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {roundDialog ? (
        <RoundDialog
          round={roundDialog.kind === "edit" ? roundDialog.round : null}
          onClose={() => setRoundDialog(null)}
        />
      ) : null}
      {addingDocument ? (
        <AddDocumentDialog
          rooms={company.rooms}
          onClose={() => setAddingDocument(false)}
        />
      ) : null}
      <ConfirmRemove
        open={removeRound !== null}
        title={t("removeRoundTitle", { name: removeRound?.name ?? "" })}
        body={t("removeRoundBody")}
        busy={busy}
        onCancel={() => setRemoveRound(null)}
        onConfirm={async () => {
          if (!removeRound) return;
          await run(() => companyService.removeRound(removeRound.id));
          setRemoveRound(null);
        }}
      />
      <ConfirmRemove
        open={removeDocument !== null}
        title={t("removeDocumentTitle", { title: removeDocument?.title ?? "" })}
        body={t("removeDocumentBody")}
        busy={busy}
        onCancel={() => setRemoveDocument(null)}
        onConfirm={async () => {
          if (!removeDocument) return;
          await run(() => companyService.removeDocument(removeDocument.id));
          setRemoveDocument(null);
        }}
      />
    </CompanyPage>
  );
}

function RoundDialog({
  round,
  onClose,
}: {
  round: CompanyRound | null;
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.fundraising");
  const tc = useTranslations("App.Company");
  const { run, busy } = useCompanyWrite();
  const [name, setName] = useState(round?.name ?? "");
  const [target, setTarget] = useState(
    round?.targetUsd === null || round?.targetUsd === undefined
      ? ""
      : String(round.targetUsd),
  );
  const [preMoney, setPreMoney] = useState(
    round?.preMoneyUsd === null || round?.preMoneyUsd === undefined
      ? ""
      : String(round.preMoneyUsd),
  );
  const [instrument, setInstrument] = useState(round?.instrument ?? "");
  const [status, setStatus] = useState<CompanyRoundStatus>(
    round?.status ?? "PLANNED",
  );
  const [closeDate, setCloseDate] = useState(round?.closeDate ?? "");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const body = {
      name: name.trim(),
      targetUsd: parseWholeNumber(target) ?? null,
      preMoneyUsd: parseWholeNumber(preMoney) ?? null,
      instrument: instrument.trim() || null,
      status,
      closeDate: closeDate || null,
    };
    const saved = await run(() =>
      round
        ? companyService.updateRound(round.id, body)
        : companyService.addRound(body),
    );
    if (saved) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{round ? t("editRound") : t("addRound")}</DialogTitle>
            <DialogDescription>{t("emptyRounds")}</DialogDescription>
          </DialogHeader>
          <Field
            label={t("fields.name")}
            value={name}
            onChange={setName}
            required
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("fields.targetUsd")}
              value={target}
              onChange={setTarget}
            />
            <Field
              label={t("fields.preMoneyUsd")}
              value={preMoney}
              onChange={setPreMoney}
            />
          </div>
          <Field
            label={t("fields.instrument")}
            value={instrument}
            onChange={setInstrument}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>{t("fields.status")}</Label>
              <Select
                value={status}
                onValueChange={(value) => {
                  const next = STATUSES.find(
                    (candidate) => candidate === value,
                  );
                  if (next) setStatus(next);
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUSES.map((candidate) => (
                    <SelectItem key={candidate} value={candidate}>
                      {t(`statuses.${candidate}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Field
              label={t("fields.closeDate")}
              type="date"
              value={closeDate}
              onChange={setCloseDate}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {tc("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddDocumentDialog({
  rooms,
  onClose,
}: {
  rooms: Company["rooms"];
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.fundraising");
  const tc = useTranslations("App.Company");
  const organizationId = useCompanyOrganization();
  const { run, busy } = useCompanyWrite();
  const fileInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<CompanyDocumentKind>("DECK");
  const [url, setUrl] = useState("");
  const [roomId, setRoomId] = useState(NO_ROOM);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (!file && !url.trim()) {
      setError(t("fileOrLink"));
      return;
    }
    setError("");
    let fileId: string | null = null;
    if (file && organizationId) {
      setUploading(true);
      try {
        const uploaded = await uploadDriveFile(file, {
          scope: "org",
          organizationId,
          folder: "Company",
        });
        if (!uploaded.resourceId) throw new Error("no catalog id");
        fileId = uploaded.resourceId;
      } catch {
        toast.error(t("uploadFailed"));
        return;
      } finally {
        setUploading(false);
      }
    }
    const added = await run(() =>
      companyService.addDocument({
        title: title.trim() || file?.name || url.trim(),
        kind,
        fileId,
        url: url.trim() || null,
        dataRoomId: roomId === NO_ROOM || !fileId ? null : roomId,
      }),
    );
    if (added) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("addDocument")}</DialogTitle>
            <DialogDescription>{t("emptyDocuments")}</DialogDescription>
          </DialogHeader>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <Field
            label={t("documentFields.title")}
            value={title}
            onChange={setTitle}
          />
          <div className="grid gap-1.5">
            <Label>{t("documentFields.kind")}</Label>
            <Select
              value={kind}
              onValueChange={(value) => {
                const next = KINDS.find((candidate) => candidate === value);
                if (next) setKind(next);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KINDS.map((candidate) => (
                  <SelectItem key={candidate} value={candidate}>
                    {t(`kinds.${candidate}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="company-document-file">
              {t("documentFields.file")}
            </Label>
            <Input id="company-document-file" ref={fileInput} type="file" />
          </div>
          <Field
            label={t("documentFields.url")}
            type="url"
            value={url}
            onChange={setUrl}
          />
          <div className="grid gap-1.5">
            <Label>{t("documentFields.dataRoomId")}</Label>
            <Select value={roomId} onValueChange={setRoomId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ROOM}>{t("notShared")}</SelectItem>
                {rooms.map((room) => (
                  <SelectItem key={room.id} value={room.id}>
                    {room.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {rooms.length === 0 ? (
              <p className="text-muted-foreground text-xs">{t("noRooms")}</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button type="submit" loading={busy || uploading}>
              {uploading ? t("uploading") : tc("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
