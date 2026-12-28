"use client";
import type { DataRoom } from "@sokosumi/core-client";
import { postDriveFolders } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, FolderOpen, LockKeyhole, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { PageEmpty } from "@/components/common/page-empty";
import { ListTableSkeleton } from "@/components/list-page-skeleton";
import { type ListColumn, ListRow, ListTable } from "@/components/list-table";
import {
  usePageListSearch,
  usePageSearchControl,
} from "@/components/page-list-search";
import { PageListSearchField } from "@/components/page-list-search-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { getBrowserCoreClient } from "@/lib/clients/core.browser.client";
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

type RoomColumn = "folder" | "storage" | "created";

/** Every room of the workspace, newest first, and the way to open one more. */
export function DataRoomsList({ organizationId }: { organizationId: string }) {
  const t = useTranslations("App.Company.dataRooms");
  const tError = useTranslations("App.Error");
  const tRoom = useTranslations("App.Drive.DataRoom");
  const tSearch = useTranslations("App.PageSearch");
  const format = useFormatter();
  const store: FileStore = { scope: "org", organizationId };
  const [making, setMaking] = useState(false);
  const rooms = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.dataRooms(store)),
    queryFn: ({ signal }) => fetchDataRooms(store, { signal }),
  });
  const { query, clear } = usePageSearchControl();
  const list = usePageListSearch(
    (rooms.data ?? []).toSorted((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    ),
    (room) => ({ primary: [roomName(room)], secondary: [room.folderPath] }),
  );
  const isFirstUse = rooms.isSuccess && rooms.data.length === 0;
  const columns: ListColumn<RoomColumn>[] = [
    {
      id: "folder",
      label: t("folder"),
      className: "hidden w-64 @3xl/list:table-cell",
    },
    {
      id: "storage",
      label: t("columns.storage"),
      className: "hidden w-44 @xl/list:table-cell",
    },
    {
      id: "created",
      label: t("columns.created"),
      className: "hidden w-32 @xl/list:table-cell",
    },
  ];
  const storageLabel = (room: DataRoom) =>
    room.storage === "private" ? t("private") : t("columns.moving");
  const makeButton = (
    <Button size="sm" onClick={() => setMaking(true)}>
      <Plus aria-hidden className="size-4" />
      {t("make")}
    </Button>
  );

  return (
    <CompanyPage
      title={t("title")}
      // The first empty page holds the button itself.
      actions={isFirstUse ? null : makeButton}
      search={rooms.data?.length ? <PageListSearchField /> : null}
    >
      {rooms.isPending ? (
        <ListTableSkeleton rows={3} />
      ) : rooms.isError ? (
        <PageEmpty
          kind="error"
          title={tError("title")}
          description={tError("description")}
          action={
            <Button
              type="button"
              variant="outline"
              loading={rooms.isFetching}
              onClick={() => void rooms.refetch()}
            >
              {tError("tryAgain")}
            </Button>
          }
        />
      ) : isFirstUse ? (
        <PageEmpty
          kind="first"
          icon={LockKeyhole}
          title={t("emptyTitle")}
          description={t("empty")}
          action={
            <>
              {makeButton}
              <Button asChild variant="outline" size="sm">
                <Link href="/drive?view=workspace">
                  {t("openFiles")}
                  <ArrowUpRight aria-hidden className="size-4" />
                </Link>
              </Button>
            </>
          }
        />
      ) : list.length === 0 ? (
        <PageEmpty
          kind="none"
          title={tSearch("noMatches")}
          description={tSearch("noMatchesDescription", { query })}
          action={
            clear ? (
              <Button variant="outline" onClick={clear}>
                {tSearch("clear")}
              </Button>
            ) : null
          }
        />
      ) : (
        <ListTable
          label={t("title")}
          title={t("name")}
          columns={columns}
          actionsLabel={tRoom("openFolder")}
        >
          {list.map((room) => (
            <ListRow
              key={room.id}
              columns={columns}
              href={`/company/data-rooms/${encodeURIComponent(room.id)}`}
              lead={
                <LockKeyhole
                  aria-hidden
                  className="text-muted-foreground size-4"
                />
              }
              title={roomName(room)}
              // The columns a narrow list has no room for.
              below={
                <>
                  <p className="text-muted-foreground truncate ps-7.5 @3xl/list:hidden">
                    {room.folderPath}
                    <span className="@xl/list:hidden">
                      {" "}
                      · {storageLabel(room)}
                    </span>
                  </p>
                  {room.storage === "private" ? null : (
                    <p className="text-muted-foreground pb-1 ps-7.5 text-pretty">
                      {tRoom(`storage.${room.storage}`)}
                    </p>
                  )}
                </>
              }
              cells={{
                folder: <span className="truncate">{room.folderPath}</span>,
                storage: <span className="truncate">{storageLabel(room)}</span>,
                created: format.dateTime(new Date(room.createdAt), {
                  dateStyle: "medium",
                }),
              }}
              actions={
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
              }
            />
          ))}
        </ListTable>
      )}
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
