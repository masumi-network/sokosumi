"use client";
import type {
  Company,
  CompanyRound,
  CompanyRoundStatus,
} from "@sokosumi/core-client";
import {
  ArrowUpRight,
  File,
  FolderOpen,
  Landmark,
  LockKeyhole,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/empty-state";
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
import { formatBytes } from "@/lib/utils/format-bytes";
import { parseWholeNumber, roundMath } from "../company-view";
import {
  useCompany,
  useCompanyOrganization,
  useCompanyWrite,
} from "../use-company";
import { CompanyPage } from "./company-page";
import { ConfirmRemove } from "./confirm-remove";
import { Field } from "./field";

const STATUSES: CompanyRoundStatus[] = ["PLANNED", "OPEN", "CLOSED"];
const ROW = "flex min-h-14 items-center gap-3 px-3 py-2";
/** The room folder the Fundraising page shows and uploads into. */
const ROOM_DOCUMENTS_FOLDER = "Documents";

function usd(format: ReturnType<typeof useFormatter>, value: number | null) {
  return value === null
    ? null
    : format.number(value, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      });
}

/** Post-money and share sold, formatted, for a round priced at its full target. */
function priced(
  format: ReturnType<typeof useFormatter>,
  targetUsd: number | null,
  preMoneyUsd: number | null,
  notation?: "compact",
) {
  const math = roundMath(targetUsd, preMoneyUsd);
  return math
    ? {
        postMoney: format.number(math.postMoneyUsd, {
          style: "currency",
          currency: "USD",
          notation,
          maximumFractionDigits: notation ? 1 : 0,
        }),
        sold: format.number(math.sold, {
          style: "percent",
          maximumFractionDigits: 1,
        }),
      }
    : null;
}

function PricedLine({ round }: { round: CompanyRound }) {
  const t = useTranslations("App.Company.fundraising");
  const line = priced(
    useFormatter(),
    round.targetUsd,
    round.preMoneyUsd,
    "compact",
  );
  return line ? (
    <span className="text-muted-foreground">{t("pricedLine", line)}</span>
  ) : null;
}

function PanelHeading({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: React.ReactNode;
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

/** The round, and each data room's Documents folder. The pipeline itself is the Fundraising board. */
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
  const date = (value: string | null) =>
    value
      ? format.dateTime(new Date(`${value}T00:00:00Z`), {
          dateStyle: "medium",
          timeZone: "UTC",
        })
      : null;
  const committed =
    company.committedUsd === null
      ? undefined
      : t("committedLine", { amount: usd(format, company.committedUsd) ?? "" });

  return (
    <CompanyPage title={tc("tabs.fundraising")}>
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        <PanelHeading
          title={t("roundsTitle")}
          detail={
            committed ? `${committed} · ${t("committedHint")}` : undefined
          }
          action={
            <div className="flex flex-wrap gap-2">
              {company.fundraisingEnabled ? (
                <Button asChild size="sm" variant="outline">
                  <Link href="/fundraising">
                    {t("openBoard")}
                    <ArrowUpRight aria-hidden className="size-4" />
                  </Link>
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRoundDialog({ kind: "add" })}
              >
                <Plus aria-hidden className="size-4" />
                {t("addRound")}
              </Button>
            </div>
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
                  <PricedLine round={round} />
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
          title={t("rooms.roomsTitle")}
          detail={t("rooms.roomsHint")}
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/company/data-rooms">
                {t("rooms.makeRoom")}
                <ArrowUpRight aria-hidden className="size-4" />
              </Link>
            </Button>
          }
        />
        {company.rooms.length === 0 ? (
          <EmptyState
            icon={LockKeyhole}
            title={t("rooms.noRoomsTitle")}
            description={t("rooms.noRooms")}
            className="py-8"
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {company.rooms.map((room) => (
              <RoomDocuments key={room.id} room={room} />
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
    </CompanyPage>
  );
}

/**
 * One room's Documents folder, read from Files. An upload here lands in that
 * folder, so Files stays the one place the room's files live.
 */
function RoomDocuments({ room }: { room: Company["rooms"][number] }) {
  const t = useTranslations("App.Company.fundraising.rooms");
  const format = useFormatter();
  const organizationId = useCompanyOrganization();
  const { run } = useCompanyWrite();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  // A FileList is live: the input's reset below empties it, so copy it first.
  async function upload(files: File[]) {
    if (!organizationId) return;
    setUploading(true);
    let failed = 0;
    for (const file of files) {
      try {
        await uploadDriveFile(file, {
          scope: "org",
          organizationId,
          folder: `${room.folderPath}/${ROOM_DOCUMENTS_FOLDER}`,
        });
      } catch {
        failed += 1;
      }
    }
    setUploading(false);
    if (failed > 0) toast.error(t("uploadFailed", { count: failed }));
    else toast.success(t("uploaded", { count: files.length }));
    // Nothing to write on Core: the read picks the new files up.
    await run(async () => undefined);
  }

  return (
    <li className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-2 p-3")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="bg-quinary text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
          <LockKeyhole aria-hidden className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <Link
            href={`/company/data-rooms/${encodeURIComponent(room.id)}`}
            className="truncate text-sm font-medium underline-offset-4 hover:underline"
          >
            {room.title}
          </Link>
          <span className="text-muted-foreground truncate text-xs">
            {room.folderPath}/{ROOM_DOCUMENTS_FOLDER} ·{" "}
            {t("files", { count: room.documents.length })}
          </span>
        </span>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="sr-only"
          aria-label={t("uploadToRoom")}
          onChange={(event) => {
            if (event.target.files?.length)
              void upload(Array.from(event.target.files));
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
          {t("uploadToRoom")}
        </Button>
        <Button
          asChild
          size="icon"
          variant="ghost"
          aria-label={t("openFolder")}
        >
          <Link
            href={`/drive?view=workspace&folder=${encodeURIComponent(`${room.folderPath}/${ROOM_DOCUMENTS_FOLDER}`)}`}
          >
            <FolderOpen aria-hidden className="size-4" />
          </Link>
        </Button>
      </div>
      {room.documents.length === 0 ? (
        <p className="text-muted-foreground px-1 text-xs">{t("noFiles")}</p>
      ) : (
        <ul className="divide-border divide-y text-sm">
          {room.documents.map((file) => (
            <li
              key={file.path}
              className="flex min-w-0 items-center gap-2 py-1.5"
            >
              <File
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
              {file.resourceId ? (
                <Link
                  href={`/drive/files/${encodeURIComponent(file.resourceId)}`}
                  className="min-w-0 flex-1 truncate underline-offset-4 hover:underline"
                >
                  {file.name}
                </Link>
              ) : (
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
              )}
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                {[
                  file.sizeBytes !== null ? formatBytes(file.sizeBytes) : null,
                  file.updatedAt
                    ? format.dateTime(new Date(file.updatedAt), {
                        dateStyle: "medium",
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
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
  const format = useFormatter();
  const pricedRound = priced(
    format,
    parseWholeNumber(target) ?? null,
    parseWholeNumber(preMoney) ?? null,
  );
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
            <p
              aria-live="polite"
              className="text-muted-foreground text-xs sm:col-span-2"
            >
              {pricedRound
                ? t("pricedHint", pricedRound)
                : t("pricedHintEmpty")}
            </p>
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
