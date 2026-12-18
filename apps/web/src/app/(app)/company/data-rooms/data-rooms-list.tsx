"use client";
import type { DataRoom } from "@sokosumi/core-client";
import { postDriveFolders } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronRight,
  FolderOpen,
  LockKeyhole,
  Plus,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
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
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
import { cn } from "@/lib/utils";
import {
  createDataRoom,
  dataRoomRefusal,
  fetchDataRooms,
} from "@/lib/utils/data-room.client";
import type { FileStore } from "@/lib/utils/file-search.client";
import { fetchWorkspaceFolders } from "@/lib/utils/file-search.client";
import {
  driveQueryKeys,
  invalidateDrive,
  splitDriveQueryKey,
} from "@/queries/drive";
import { useScopedQuery } from "@/queries/scoped-queries";
import { CompanyPage } from "../components/company-page";

function roomName(room: DataRoom): string {
  return room.title ?? room.folderPath.split("/").at(-1) ?? room.folderPath;
}

/** Every room of the workspace, newest first, and the way to open one more. */
export function DataRoomsList({ organizationId }: { organizationId: string }) {
  const t = useTranslations("App.Company.dataRooms");
  const tError = useTranslations("App.Error");
  const tRoom = useTranslations("App.Drive.DataRoom");
  const format = useFormatter();
  const store: FileStore = { scope: "org", organizationId };
  const [making, setMaking] = useState(false);
  const rooms = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.dataRooms(store)),
    queryFn: ({ signal }) => fetchDataRooms(store, { signal }),
  });
  const list = (rooms.data ?? []).toSorted((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );

  return (
    <CompanyPage
      title={t("title")}
      actions={
        <Button size="sm" onClick={() => setMaking(true)}>
          <Plus aria-hidden className="size-4" />
          {t("make")}
        </Button>
      }
    >
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
        {rooms.isPending ? (
          <>
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </>
        ) : rooms.isError ? (
          <EmptyState
            icon={LockKeyhole}
            title={tError("title")}
            description={tError("description")}
            messageRole="alert"
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                loading={rooms.isFetching}
                onClick={() => void rooms.refetch()}
              >
                {tError("tryAgain")}
              </Button>
            }
          />
        ) : list.length === 0 ? (
          <EmptyState
            icon={LockKeyhole}
            title={t("emptyTitle")}
            description={t("empty")}
            action={
              <Button asChild variant="outline" size="sm">
                <Link href="/drive?view=workspace">
                  {t("openFiles")}
                  <ArrowUpRight aria-hidden className="size-4" />
                </Link>
              </Button>
            }
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {list.map((room) => (
              <li
                key={room.id}
                className={cn(
                  HOLDER_ITEM_CLASS,
                  HOLDER_ITEM_HOVER_CLASS,
                  "flex min-h-14 items-center gap-2 pr-2",
                )}
              >
                <Link
                  href={`/company/data-rooms/${encodeURIComponent(room.id)}`}
                  className="focus-visible:ring-ring flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-3 outline-none focus-visible:ring-2"
                >
                  <span className="bg-quinary text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-md">
                    <LockKeyhole aria-hidden className="size-4" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm font-medium">
                      {roomName(room)}
                    </span>
                    <span className="text-muted-foreground truncate text-xs">
                      {room.folderPath} ·{" "}
                      {room.storage === "private"
                        ? t("private")
                        : tRoom(`storage.${room.storage}`)}
                    </span>
                  </span>
                  <span className="text-muted-foreground hidden text-xs tabular-nums sm:inline">
                    {format.dateTime(new Date(room.createdAt), {
                      dateStyle: "medium",
                    })}
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0"
                  />
                </Link>
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  aria-label={tRoom("openFolder")}
                >
                  <Link
                    href={`/drive?view=workspace&folder=${encodeURIComponent(room.folderPath)}`}
                  >
                    <FolderOpen aria-hidden className="size-4" />
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {making ? (
        <MakeRoomDialog store={store} onClose={() => setMaking(false)} />
      ) : null}
    </CompanyPage>
  );
}

const NO_FOLDER = "";
/** Where rooms made here get their folder in Files. */
const ROOMS_FOLDER = "Data rooms";

/**
 * Makes a room from a new folder in Files (`Data rooms/<name>`), or from a
 * folder that is already there, then opens it to invite. Files stays the
 * source of truth: the room is that folder.
 */
function MakeRoomDialog({
  store,
  onClose,
}: {
  store: FileStore;
  onClose: () => void;
}) {
  const t = useTranslations("App.Company.dataRooms");
  const tc = useTranslations("App.Company");
  const tRoom = useTranslations("App.Drive.DataRoom");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState(NO_FOLDER);
  const [busy, setBusy] = useState(false);
  const folders = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.folders(store)),
    queryFn: ({ signal }) => fetchWorkspaceFolders({ store, signal }),
  });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const folderPath =
      mode === "new" ? `${ROOMS_FOLDER}/${name.trim()}` : folder;
    if (mode === "new" ? !name.trim() : !folder) return;
    setBusy(true);
    try {
      if (mode === "new") {
        await postDriveFolders({
          client: getBrowserCoreClient(),
          body: {
            folderPath,
            scope: "org",
            organizationId: store.organizationId ?? "",
          },
          throwOnError: true,
        });
      }
      const made = await createDataRoom({ store, folderPath });
      void invalidateDrive(queryClient, store);
      toast.success(tRoom("made"));
      router.push(`/company/data-rooms/${made.id}?invite=1`);
    } catch (error) {
      toast.error(dataRoomRefusal(error) ?? tRoom("saveFailed"));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t("make")}</DialogTitle>
            <DialogDescription>{tRoom("makeDescriptionOrg")}</DialogDescription>
          </DialogHeader>
          <RadioGroup
            value={mode}
            onValueChange={(value) =>
              setMode(value === "existing" ? "existing" : "new")
            }
            className="grid gap-2"
          >
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="new" />
              {t("newFolder")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="existing" />
              {t("existingFolder")}
            </label>
          </RadioGroup>
          {mode === "new" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="company-room-name">{t("name")}</Label>
              <Input
                id="company-room-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
              <p className="text-muted-foreground text-xs">
                {t("newFolderHint", { folder: ROOMS_FOLDER })}
              </p>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label>{t("folder")}</Label>
              <Select value={folder} onValueChange={setFolder}>
                <SelectTrigger>
                  <SelectValue placeholder={t("pickFolder")} />
                </SelectTrigger>
                <SelectContent>
                  {(folders.data ?? []).map((path) => (
                    <SelectItem key={path} value={path}>
                      {path}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">{t("folderHint")}</p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tc("cancel")}
            </Button>
            <Button
              type="submit"
              loading={busy}
              disabled={mode === "new" ? !name.trim() : !folder}
            >
              <LockKeyhole aria-hidden className="size-4" />
              {tRoom("make")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
