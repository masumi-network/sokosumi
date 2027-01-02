"use client";
import type {
  FundraisingPipeline,
  FundraisingProspect,
  FundraisingStage,
} from "@sokosumi/core-client";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import {
  ContactAvatar,
  ReplyChip,
} from "@/app/contacts/components/contact-visuals";
import { primaryEmail } from "@/app/contacts/contacts-view";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import {
  countByStage,
  FUNDRAISING_STAGES,
  sortProspects,
} from "../fundraising-view";
import {
  useFundraisingPipeline,
  useOrganizationMembers,
  useProspectUpdate,
} from "../use-fundraising";
import { FindInvestors } from "./find-investors";
import { IntroCell } from "./intro-cell";
import { OwnerSelect, StageSelect } from "./prospect-controls";
import { ProspectSheet } from "./prospect-sheet";

const ALL = "all";
const CELL = "px-3 py-2";

/** The investor's data room record in a few words. */
export function RoomSummary({
  visit,
  now,
}: {
  visit: FundraisingProspect["dataRoom"];
  now: Date;
}) {
  const t = useTranslations("App.Fundraising.room");
  const format = useFormatter();
  if (!visit)
    return <span className="text-muted-foreground">{t("notInvited")}</span>;
  if (visit.revoked)
    return <span className="text-muted-foreground">{t("revoked")}</span>;
  if (!visit.lastVisitAt)
    return (
      <span className="text-muted-foreground">
        {t("invited", {
          when: format.relativeTime(new Date(visit.invitedAt), now),
        })}
      </span>
    );
  return (
    <span className="flex min-w-0 flex-col">
      <span className="tabular-nums">
        {t("opened", { views: visit.views })}
      </span>
      <span className="text-muted-foreground truncate text-xs">
        {format.relativeTime(new Date(visit.lastVisitAt), now)}
      </span>
    </span>
  );
}

export function FundraisingBoard({
  initialData,
}: {
  initialData: FundraisingPipeline;
}) {
  const t = useTranslations("App.Fundraising");
  const tSearch = useTranslations("App.PageSearch");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { data } = useFundraisingPipeline(initialData);
  const members = useOrganizationMembers();
  const update = useProspectUpdate();
  const [stageFilter, setStageFilter] = useState<FundraisingStage | typeof ALL>(
    ALL,
  );
  const [openId, setOpenId] = useState<string | null>(null);
  // The sheet has no Radix trigger, so closing it puts focus back on what opened it.
  const opener = useRef<HTMLElement | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const allToggle = useRef<HTMLButtonElement>(null);
  const openSheet = (contactId: string, from: HTMLElement | null) => {
    opener.current = from;
    setOpenId(contactId);
  };

  const pipeline = data ?? initialData;
  const counts = countByStage(pipeline.prospects);
  const rows = sortProspects(
    stageFilter === ALL
      ? pipeline.prospects
      : pipeline.prospects.filter((p) => p.stage === stageFilter),
  );
  const open = pipeline.prospects.find((p) => p.contact.id === openId) ?? null;
  const room = pipeline.rooms[0] ?? null;

  if (!pipeline.list)
    return (
      <Empty title={t("noListTitle")} body={t("noList")}>
        <Button asChild variant="outline" size="sm">
          <Link href="/contacts">{t("openContacts")}</Link>
        </Button>
      </Empty>
    );

  return (
    <div ref={board} className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold tracking-tight">{t("title")}</h2>
          <p className="text-muted-foreground text-sm">
            {t("subtitle", { count: pipeline.prospects.length })}
            {room ? ` · ${room.title}` : ""}
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={`/contacts?list=${encodeURIComponent(pipeline.list.id)}`}>
            {t("openList")}
            <ArrowUpRight aria-hidden className="size-4" />
          </Link>
        </Button>
      </header>

      <ToggleGroup
        type="single"
        aria-label={t("columns.stage")}
        value={stageFilter}
        onValueChange={(value) => {
          if (value === ALL) setStageFilter(ALL);
          else {
            const stage = FUNDRAISING_STAGES.find((s) => s === value);
            if (stage) setStageFilter(stage);
          }
        }}
        className="justify-start overflow-x-auto"
      >
        <ToggleGroupItem
          ref={allToggle}
          value={ALL}
          className="flex-none gap-1.5"
        >
          {t("all")}
          <span className="text-muted-foreground text-xs tabular-nums">
            {pipeline.prospects.length}
          </span>
        </ToggleGroupItem>
        {FUNDRAISING_STAGES.map((stage) => (
          <ToggleGroupItem
            key={stage}
            value={stage}
            className="flex-none gap-1.5"
          >
            {t(`stages.${stage}`)}
            <span className="text-muted-foreground text-xs tabular-nums">
              {counts[stage]}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      <FindInvestors pipeline={pipeline} />

      {pipeline.prospects.length === 0 ? (
        <Empty title={t("emptyTitle")} body={t("empty")}>
          <Button asChild variant="outline" size="sm">
            <Link
              href={`/contacts?list=${encodeURIComponent(pipeline.list.id)}`}
            >
              {t("openList")}
            </Link>
          </Button>
        </Empty>
      ) : rows.length === 0 ? (
        <Empty
          title={t("stageEmpty", {
            stage: stageFilter === ALL ? "" : t(`stages.${stageFilter}`),
          })}
        >
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              // The button leaves with this block; focus moves to the filter it resets.
              allToggle.current?.focus();
              setStageFilter(ALL);
            }}
          >
            {t("showAll")}
          </Button>
        </Empty>
      ) : (
        <div className="border-border-tertiary overflow-x-auto rounded-xl border">
          <Table className="min-w-[880px] table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(CELL, "w-[22%]")}>
                  {t("columns.investor")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[11%]")}>
                  {t("columns.stage")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[10%]")}>
                  {t("columns.owner")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[26%]")}>
                  {t("columns.nextAction")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[12%]")}>
                  {t("columns.lastTouch")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[13%]")}>
                  {t("columns.dataRoom")}
                </TableHead>
                <TableHead className={cn(CELL, "w-[6%] text-right")}>
                  {t("columns.cheque")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={7} className="py-8 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <p className="text-muted-foreground text-sm">
                        {tSearch("noMatches")}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setStageFilter(ALL)}
                      >
                        {t("all")}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((prospect) => {
                  const { contact } = prospect;
                  const email = primaryEmail(contact.channels);
                  return (
                    <TableRow
                      key={contact.id}
                      data-testid="fundraising-row"
                      className={cn(
                        "cursor-pointer",
                        openId === contact.id && "bg-quinary",
                      )}
                      onClick={(event) =>
                        openSheet(
                          contact.id,
                          event.currentTarget.querySelector("[data-investor]"),
                        )
                      }
                    >
                      <TableCell className={CELL}>
                        <div className="flex min-w-0 items-center gap-3">
                          <ContactAvatar
                            name={contact.name}
                            src={contact.avatarUrl}
                            email={email}
                            kind={contact.kind}
                            className="size-8"
                          />
                          {/* The row's click is mouse-only; this button is the keyboard's way into the sheet. */}
                          <button
                            type="button"
                            data-investor
                            className="focus-visible:ring-ring min-w-0 rounded-sm text-start outline-hidden focus-visible:ring-2"
                            onClick={(event) => {
                              event.stopPropagation();
                              openSheet(contact.id, event.currentTarget);
                            }}
                          >
                            <span className="block truncate font-medium">
                              {contact.name}
                            </span>
                            <span className="text-muted-foreground block truncate text-xs">
                              {[contact.organization, contact.role]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </button>
                        </div>
                      </TableCell>
                      <TableCell
                        className={CELL}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <StageSelect
                          value={prospect.stage}
                          onChange={(stage) =>
                            void update.updateProspect(prospect, { stage })
                          }
                        />
                      </TableCell>
                      <TableCell
                        className={CELL}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <OwnerSelect
                          owner={prospect.owner}
                          members={members.data ?? []}
                          onChange={(ownerUserId) =>
                            void update.updateProspect(prospect, {
                              ownerUserId,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell
                        className={CELL}
                        onClick={(event) => event.stopPropagation()}
                      >
                        <IntroCell
                          prospect={prospect}
                          pipeline={pipeline}
                          now={now}
                          onOpenSheet={(from) => openSheet(contact.id, from)}
                        />
                      </TableCell>
                      <TableCell className={cn(CELL, "text-sm")}>
                        {contact.lastContactAt ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="tabular-nums">
                              {format.relativeTime(
                                new Date(contact.lastContactAt),
                                now,
                              )}
                            </span>
                            {contact.replyState ? (
                              <ReplyChip
                                state={contact.replyState}
                                since={contact.awaitingReplySince}
                                now={now}
                                plain
                              />
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">
                            {t("noTouch")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className={cn(CELL, "text-sm")}>
                        <RoomSummary visit={prospect.dataRoom} now={now} />
                      </TableCell>
                      <TableCell
                        className={cn(CELL, "text-right text-sm tabular-nums")}
                      >
                        {prospect.ticketSize ?? (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      )}

      <ProspectSheet
        prospect={open}
        pipeline={pipeline}
        listId={pipeline.list.id}
        members={members.data ?? []}
        now={now}
        onClose={() => setOpenId(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // A stage change can filter the investor off the board; then the active filter takes focus.
          const target = opener.current?.isConnected
            ? opener.current
            : board.current?.querySelector<HTMLElement>(
                '[data-slot="toggle-group-item"][data-state="on"]',
              );
          target?.focus();
        }}
      />
    </div>
  );
}

function Empty({
  title,
  body,
  children,
}: {
  title: string;
  body?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-border-tertiary flex flex-col items-center gap-3 rounded-xl border px-6 py-16 text-center">
      <h3 className="font-semibold">{title}</h3>
      {body ? (
        <p className="text-muted-foreground max-w-md text-sm text-pretty">
          {body}
        </p>
      ) : null}
      {children}
    </div>
  );
}
