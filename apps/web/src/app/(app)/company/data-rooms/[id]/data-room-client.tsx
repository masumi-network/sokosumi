"use client";

import { ArrowLeft, Check, Copy, FolderOpen, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import { FundraisingLink } from "@/app/fundraising/components/fundraising-link";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClipboard } from "@/hooks/effects/use-clipboard";
import { useSession } from "@/lib/auth/auth.client";
import { cn } from "@/lib/utils";
import { fetchDataRoom } from "@/lib/utils/data-room.client";
import { driveStoreForActiveWorkspace } from "@/lib/utils/drive-file-list.client";
import type { FileStore } from "@/lib/utils/file-search.client";
import { driveQueryKeys, splitDriveQueryKey } from "@/queries/drive";
import { useScopedQuery } from "@/queries/scoped-queries";
import { DataRoomActivity } from "./data-room-activity";
import { DataRoomColleagues } from "./data-room-colleagues";
import { DataRoomCompanyPanel } from "./data-room-company";
import { DataRoomContents } from "./data-room-contents";
import { DataRoomPeople } from "./data-room-people";
import { DataRoomQuestions } from "./data-room-questions";
import { DataRoomSettingsPanel } from "./data-room-settings";

const ROOM_TABS = [
  "people",
  "activity",
  "questions",
  "contents",
  "company",
  "settings",
] as const;

/**
 * The open tab and the question to answer live in the URL, so Needs you can
 * open a room on its Questions tab at one question, and does the same when
 * that room is already on screen and only the search changes.
 */
const roomUrlState = {
  tab: parseAsStringLiteral(ROOM_TABS).withDefault("people"),
  question: parseAsString,
  // Set by "Make data room": the new room opens ready to invite.
  invite: parseAsString,
};

export function DataRoomClient({ roomId }: { roomId: string }) {
  const t = useTranslations("App.Drive.DataRoom");
  const { data: session } = useSession();
  const [{ tab, question: focusQuestionId, invite }, setUrlState] =
    useQueryStates(roomUrlState);
  const focusInvite = invite !== null;
  const store: FileStore = driveStoreForActiveWorkspace(
    session?.session?.activeOrganizationId ?? null,
  );
  const query = useScopedQuery({
    ...splitDriveQueryKey(driveQueryKeys.dataRoom(store, roomId)),
    queryFn: ({ signal }) => fetchDataRoom({ store, roomId, signal }),
    enabled: Boolean(session),
  });
  const { copied, copy } = useClipboard({
    copySuccessMessage: t("linkCopied"),
    copyErrorMessage: t("linkCopyFailed"),
  });

  // A failed refetch (an upload while offline) keeps the room on screen.
  if (query.isError && !query.data)
    return (
      <EmptyState
        messageRole="alert"
        icon={LockKeyhole}
        title={t("loadFailed")}
        description={t("loadFailedDescription")}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild variant="outline" className="min-h-11 md:min-h-10">
              <Link href="/company/data-rooms">
                <ArrowLeft aria-hidden />
                {t("backToRooms")}
              </Link>
            </Button>
            <Button
              className="min-h-11 md:min-h-10"
              onClick={() => void query.refetch()}
            >
              {t("retry")}
            </Button>
          </div>
        }
      />
    );
  if (!query.data)
    return (
      <div className="grid gap-3 p-4" role="status">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-40 w-full" />
      </div>
    );

  const { room, members, rows, colleagues, canChooseColleagues } = query.data;
  const name =
    room.title ?? room.folderPath.split("/").at(-1) ?? room.folderPath;
  const link =
    typeof window === "undefined"
      ? ""
      : `${window.location.origin}/share/rooms/${encodeURIComponent(room.token)}`;

  return (
    <div className="flex w-full flex-col gap-4 p-4">
      <header className="flex min-w-0 flex-wrap items-center gap-3">
        <Button
          asChild
          variant="ghost"
          size="icon"
          aria-label={t("backToRooms")}
        >
          <Link href="/company/data-rooms">
            <ArrowLeft className="size-4" />
          </Link>
        </Button>
        <span className="bg-muted flex size-10 shrink-0 items-center justify-center rounded-lg">
          <LockKeyhole aria-hidden className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold">{name}</h1>
          <p className="text-muted-foreground truncate text-xs">
            {room.folderPath}
          </p>
          <p className="text-muted-foreground text-sm text-pretty">
            {t(`storage.${room.storage}`)}
          </p>
        </div>
        {/* The room is this folder in Files: the one place to add, move or rename its files. */}
        <Button asChild variant="outline" size="sm" className="max-md:size-10">
          <Link
            href={`/drive?view=workspace&folder=${encodeURIComponent(room.folderPath)}`}
          >
            <FolderOpen aria-hidden className="size-4" />
            <span className="max-md:sr-only">{t("openFolder")}</span>
          </Link>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          // An icon on a phone, so the name and privacy line keep the row.
          className="max-md:size-10"
          disabled={!link}
          onClick={() => void copy(link)}
        >
          {copied ? (
            <Check aria-hidden className="size-4" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
          <span className="max-md:sr-only">{t("copyLink")}</span>
        </Button>
        <FundraisingLink />
      </header>

      <Tabs
        value={tab}
        onValueChange={(next) => {
          const picked = ROOM_TABS.find((value) => value === next);
          // A tab chosen by hand lets go of the question Needs you pointed
          // at, so the next click on that question focuses it again.
          if (picked) void setUrlState({ tab: picked, question: null });
        }}
        className="gap-3"
      >
        {/* Six tabs are wider than a phone: scroll them, or Settings is cut off. */}
        <TabsList className="app-scrollbar max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="people">
            {t("tabs.people", {
              count: members.filter((m) => !m.revokedAt).length,
            })}
          </TabsTrigger>
          <TabsTrigger value="activity">{t("tabs.activity")}</TabsTrigger>
          <TabsTrigger value="questions">{t("tabs.questions")}</TabsTrigger>
          <TabsTrigger value="contents">{t("tabs.contents")}</TabsTrigger>
          <TabsTrigger value="company">{t("tabs.company")}</TabsTrigger>
          <TabsTrigger value="settings">{t("tabs.settings")}</TabsTrigger>
        </TabsList>
        <div className={cn(HOLDER_CLASS, "grid gap-2")}>
          <TabsContent value="people" className="grid gap-2">
            {store.scope === "org" && store.organizationId && colleagues ? (
              <DataRoomColleagues
                store={store}
                organizationId={store.organizationId}
                roomId={room.id}
                makerId={room.createdByUserId}
                colleagues={colleagues}
                canChoose={canChooseColleagues}
              />
            ) : null}
            <DataRoomPeople
              store={store}
              roomId={room.id}
              members={members}
              rows={rows}
              focusInvite={focusInvite}
            />
          </TabsContent>
          <TabsContent value="activity">
            <DataRoomActivity
              store={store}
              roomId={room.id}
              members={members}
              rows={rows}
            />
          </TabsContent>
          <TabsContent value="questions">
            <DataRoomQuestions
              store={store}
              roomId={room.id}
              rows={rows}
              focusQuestionId={focusQuestionId}
            />
          </TabsContent>
          {/* min-w-0 down to the file list: a long file name truncates instead of widening the tab on a phone. */}
          <TabsContent value="contents" className="min-w-0">
            <DataRoomContents
              store={store}
              roomId={room.id}
              folderPath={room.folderPath}
              rows={rows}
            />
          </TabsContent>
          <TabsContent value="company">
            <DataRoomCompanyPanel store={store} room={room} rows={rows} />
          </TabsContent>
          <TabsContent value="settings">
            <DataRoomSettingsPanel store={store} room={room} rows={rows} />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
