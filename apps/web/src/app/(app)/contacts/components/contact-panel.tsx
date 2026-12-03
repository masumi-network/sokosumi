"use client";
import type {
  Contact,
  ContactActivity,
  ContactChannelType,
  ContactDetail,
  ContactInteraction,
  ContactKnownBy,
  ContactList,
} from "@sokosumi/core-client";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  AtSign,
  Bot,
  Building2,
  CalendarDays,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  GitMerge,
  type LucideIcon,
  Mail,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  Phone,
  Plus,
  Trash2,
  UserRound,
  UserSearch,
  UsersRound,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { toast } from "sonner";
import {
  channelHref,
  channelLabel,
  coreErrorOf,
  IMPORTANCE_LEVELS,
  isFollowUpDue,
  primaryEmail,
  sortChannels,
} from "@/app/contacts/contacts-view";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useSession } from "@/lib/auth/auth.client";
import { contactsService } from "@/lib/services/contacts.client";
import { cn } from "@/lib/utils";
import { ChannelTypeSelect } from "./channel-type-select";
import {
  CopyContactLinkItem,
  useContactWorkspaceId,
} from "./contact-link-workspace";
import { ContactListDialog } from "./contact-list-dialog";
import {
  ChannelIcon,
  ContactAvatar,
  ListChip,
  ListOption,
  PersonAvatar,
  ReplyChip,
  ScoreMeter,
  StageChip,
} from "./contact-visuals";
import { GroupedRadioItems, useStageOptions } from "./contacts-toolbar";
import { InlineField } from "./inline-field";
import { useContactArchive } from "./use-contact-archive";
import {
  useContactUpdate,
  useContactUser,
  useImportanceUpdate,
  useListToggle,
} from "./use-contact-update";
import {
  CONTACT_DUPLICATES_KEY,
  contactKey,
  refreshContacts,
  type Teammate,
  writeContact,
} from "./use-contacts-data";

const INTERACTION_ICONS: Record<ContactInteraction["channel"], LucideIcon> = {
  EMAIL: Mail,
  MEETING: CalendarDays,
  SLACK: MessageSquare,
  CALL: Phone,
  MANUAL: PenLine,
  OTHER: MessageSquare,
  X: AtSign,
};

interface Props {
  contactId: string;
  lists: ContactList[];
  teammates: Teammate[];
  onClose: () => void;
  /** Where focus goes when the panel closes, instead of the page. */
  onCloseAutoFocus?: (event: Event) => void;
  onOpenContact: (id: string) => void;
  onMerge: (contacts: Contact[]) => void;
}

/** One person: how to reach them, what the team knows, and every touchpoint. */
export function ContactPanel({
  contactId,
  lists,
  teammates,
  onClose,
  onCloseAutoFocus,
  onOpenContact,
  onMerge,
}: Props) {
  const t = useTranslations("App.Contacts.panel");
  const workspaceId = useContactWorkspaceId();
  const detail = useQuery({
    queryKey: [...contactKey(contactId), workspaceId],
    queryFn: () => contactsService.get(contactId),
  });
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-xl"
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {detail.data ? (
          <>
            {detail.data.archivedAt ? (
              <ArchivedNotice contact={detail.data} />
            ) : null}
            <PanelBody
              contact={detail.data}
              lists={lists}
              teammates={teammates}
              onClose={onClose}
              onOpenContact={onOpenContact}
              onMerge={onMerge}
            />
            <DocumentsSection contact={detail.data} />
            {/* Outside the body, so an archived contact's history still pages. */}
            <TimelineSection contact={detail.data} />
            <ActivitySection contact={detail.data} />
          </>
        ) : detail.error ? (
          <div className="grid gap-3 p-6">
            <SheetTitle>{t("notFoundTitle")}</SheetTitle>
            <SheetDescription>{t("notFound")}</SheetDescription>
            <Button
              variant="outline"
              className="w-fit"
              onClick={() => void detail.refetch()}
            >
              {t("retry")}
            </Button>
          </div>
        ) : (
          <div className="grid gap-4 p-6" role="status">
            <SheetTitle className="sr-only">{t("loading")}</SheetTitle>
            <div className="flex items-center gap-4">
              <Skeleton className="size-14 rounded-full" />
              <div className="grid flex-1 gap-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-56" />
              </div>
            </div>
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t px-6 py-5">
      <div className="mb-3 flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] items-center gap-3">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** "3 interactions · Follows you on X", from the reader's side when it is them. */
function knownByDetail(
  person: ContactKnownBy,
  isReader: boolean,
  t: ReturnType<typeof useTranslations<"App.Contacts">>,
): string {
  const x =
    person.followsOnX && person.followedOnX
      ? "mutual"
      : person.followsOnX
        ? "follows"
        : person.followedOnX
          ? "followed"
          : null;
  return [
    person.interactionCount
      ? t("panel.interactionCount", { count: person.interactionCount })
      : null,
    x
      ? isReader
        ? t(`panel.xYou.${x}`)
        : t(`panel.x.${x}`, { name: person.name })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function PanelBody({
  contact,
  lists,
  teammates,
  onClose,
  onOpenContact,
  onMerge,
}: Omit<Props, "contactId"> & { contact: ContactDetail }) {
  const t = useTranslations("App.Contacts");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const cache = useQueryClient();
  const update = useContactUpdate();
  const save = (fields: Parameters<typeof update>[1], optimistic = {}) =>
    update(contact, fields, optimistic);
  const setImportance = useImportanceUpdate();
  const importance = contact.score?.importance ?? null;
  const importanceNote =
    contact.score?.importanceSource === "JEV"
      ? contact.score.importanceReason
        ? t("importance.byJevBecause", {
            reason: contact.score.importanceReason
              .split(",")
              .map((key) => t(`importance.reasons.${key}`))
              .join(", "),
          })
        : t("importance.byJev")
      : contact.score?.importanceSource === "MANUAL"
        ? t("importance.byYou")
        : contact.score?.importanceSource === "SOKO_BOT"
          ? t("importance.byBot")
          : t("importance.notYet");
  const creator =
    teammates.find((person) => person.id === contact.createdByUserId) ?? null;
  const { data: session } = useSession();
  const meId = session?.user.id ?? null;
  const setUser = useContactUser();
  const manualLists = lists.filter((list) => list.kind === "manual");
  const [enriching, setEnriching] = useState(false);
  const [creatingList, setCreatingList] = useState(false);
  const listsTrigger = useRef<HTMLButtonElement>(null);

  /**
   * Puts this person on a list just made from their panel. On failure the
   * list stays, so trying again only adds them: never a second list.
   */
  async function addToNewList(list: Pick<ContactList, "id" | "name">) {
    try {
      await contactsService.changeMembers(list.id, { add: [contact.id] });
    } catch {
      toast.error(
        t("panel.newListAddFailed", { list: list.name, name: contact.name }),
        {
          action: {
            label: t("panel.retry"),
            onClick: () => void addToNewList(list),
          },
        },
      );
    }
    await refreshContacts(cache, contact.id);
  }

  const { toggleList, isSaving } = useListToggle();

  async function enrich() {
    setEnriching(true);
    try {
      const result = await contactsService.enrich(contact.id);
      await refreshContacts(cache, contact.id);
      await cache.invalidateQueries({
        queryKey: ["contact-timeline", contact.id],
      });
      const source = result.sourceUrl;
      if (result.filled.length && source)
        toast.success(
          t("panel.enriched", {
            fields: result.filled
              .map((field) => t(`panel.fields.${field}`))
              .join(", "),
          }),
          {
            action: {
              label: t("panel.openSource"),
              onClick: () => window.open(source, "_blank", "noopener"),
            },
          },
        );
      else toast(t("panel.enrichedNone"));
    } catch (error) {
      toast.error(coreErrorOf(error).message ?? t("panel.enrichFailed"));
    } finally {
      setEnriching(false);
    }
  }

  const archive = useContactArchive();

  const subtitle = [contact.role, contact.organization]
    .filter(Boolean)
    .join(t("panel.roleAt"));
  const due = isFollowUpDue(contact.followUpAt, new Date());
  const email = primaryEmail(contact.channels);
  const stageOptions = useStageOptions();
  const connections = CONNECTION_TYPES.filter((type) =>
    contact.channels.some((channel) => channel.type === type),
  );

  // An archived contact is read-only until restored; Restore sits above. The
  // fieldset stops native controls; Radix menus open on pointerdown, which a
  // fieldset does not stop, so each menu trigger is disabled itself too.
  const archived = !!contact.archivedAt;

  return (
    <fieldset disabled={archived} className="flex min-w-0 flex-col">
      <header className="flex items-start gap-4 px-6 pt-6 pb-5 pe-14">
        <ContactAvatar
          name={contact.name}
          src={contact.avatarUrl}
          email={email}
          kind={contact.kind}
          className="size-14 [&_[data-slot=avatar-fallback]]:text-base [&_svg]:size-6"
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <SheetTitle className="sr-only">{contact.name}</SheetTitle>
          <InlineField
            label={t("panel.name")}
            value={contact.name}
            placeholder={t("panel.name")}
            maxLength={200}
            displayClassName="text-lg font-semibold tracking-tight"
            onSave={(name) => (name ? save({ name }) : Promise.resolve())}
          />
          <SheetDescription className="truncate">
            {contact.kind === "ORGANIZATION"
              ? [t("kinds.ORGANIZATION"), contact.organization]
                  .filter(Boolean)
                  .join(" · ")
              : subtitle || t("panel.noRole")}
          </SheetDescription>
          {email ? (
            <div className="-ms-2 flex min-w-0 items-center">
              <a
                href={`mailto:${email}`}
                className="hover:bg-accent transition-colors flex min-h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm"
              >
                <Mail
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="truncate">{email}</span>
              </a>
              <Button
                size="icon"
                variant="ghost"
                className="text-muted-foreground size-10 shrink-0 md:size-8"
                aria-label={t("grid.copyEmail", { email })}
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(email)
                    .then(() => toast.success(t("grid.emailCopied")))
                }
              >
                <Copy aria-hidden className="size-4" />
              </Button>
            </div>
          ) : null}
          {contact.replyState ? (
            <p className="flex items-center gap-2 text-sm">
              <ReplyChip
                state={contact.replyState}
                since={contact.awaitingReplySince}
                now={now}
              />
              <span className="text-muted-foreground truncate text-xs">
                {contact.awaitingReplySince
                  ? t("panel.waitingSince", {
                      date: format.dateTime(
                        new Date(contact.awaitingReplySince),
                        { day: "numeric", month: "short" },
                      ),
                    })
                  : contact.lastInboundAt
                    ? t("panel.heardFrom", {
                        when: format.relativeTime(
                          new Date(contact.lastInboundAt),
                          now,
                        ),
                      })
                    : null}
              </span>
            </p>
          ) : null}
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            {contact.createdBySokoBotId ? (
              <Bot aria-hidden className="size-3.5" />
            ) : creator ? (
              <PersonAvatar person={creator} className="size-4" />
            ) : null}
            {contact.createdBySokoBotId
              ? t("panel.addedByBot", {
                  when: format.relativeTime(new Date(contact.createdAt), now),
                })
              : t("panel.addedBy", {
                  name: creator?.name ?? t("panel.someone"),
                  when: format.relativeTime(new Date(contact.createdAt), now),
                })}
          </p>
          {contact.user ? (
            <p className="flex items-center gap-1.5 text-xs font-medium">
              <PersonAvatar person={contact.user} className="size-4" />
              {contact.user.id === meId
                ? t("panel.isYou")
                : t("panel.isTeammate", { name: contact.user.name })}
            </p>
          ) : null}
        </div>
        {contact.kind === "PERSON" && !archived ? (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0"
            title={t("panel.enrichHint")}
            aria-label={t("panel.enrichHint")}
            loading={enriching}
            onClick={() => void enrich()}
          >
            <UserSearch aria-hidden className="size-4" />
            <span className="sr-only sm:not-sr-only">{t("panel.enrich")}</span>
          </Button>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={archived}>
            <Button
              size="icon"
              variant="ghost"
              className="text-muted-foreground size-10 shrink-0 md:size-8"
              aria-label={t("panel.menu")}
            >
              <MoreHorizontal aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <CopyContactLinkItem contactId={contact.id} />
            <DropdownMenuItem
              onClick={() =>
                void save({
                  kind: contact.kind === "PERSON" ? "ORGANIZATION" : "PERSON",
                })
              }
            >
              {contact.kind === "PERSON" ? (
                <Building2 aria-hidden className="size-4" />
              ) : (
                <UserRound aria-hidden className="size-4" />
              )}
              {contact.kind === "PERSON"
                ? t("panel.markOrganization")
                : t("panel.markPerson")}
            </DropdownMenuItem>
            {contact.kind === "PERSON" ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <UsersRound aria-hidden className="size-4" />
                  {t("panel.thisIs")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-80 min-w-48 overflow-y-auto">
                  <DropdownMenuRadioGroup
                    value={contact.user?.id ?? ""}
                    onValueChange={(userId) =>
                      void setUser(contact, userId || null)
                    }
                  >
                    {teammates.map((person) => (
                      <DropdownMenuRadioItem
                        key={person.id}
                        value={person.id}
                        className="gap-2"
                      >
                        <PersonAvatar person={person} />
                        {person.id === meId
                          ? t("panel.thisIsMe", { name: person.name })
                          : person.name}
                      </DropdownMenuRadioItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuRadioItem value="">
                      {t("panel.thisIsNoOne")}
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => void archive(contact, onClose)}
            >
              <Trash2 aria-hidden className="size-4" />
              {t("panel.archive")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {contact.mergeSuggestions.length && !archived ? (
        <MergeBanner
          contact={contact}
          onOpenContact={onOpenContact}
          onMerge={onMerge}
        />
      ) : null}

      <dl className="grid gap-1 px-6 pb-5">
        <Property label={t("columns.stage")}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={archived}>
              <button
                type="button"
                aria-label={t("panel.changeStage", {
                  stage: t(`stages.${contact.stage}`),
                })}
                className="hover:bg-accent transition-colors focus-visible:ring-ring -mx-2 flex min-h-9 items-center rounded-md px-2 outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50"
              >
                <StageChip stage={contact.stage} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-96 min-w-48 overflow-y-auto"
            >
              <DropdownMenuRadioGroup
                value={contact.stage}
                onValueChange={(stage) =>
                  void save({ stage: stage as Contact["stage"] })
                }
              >
                <GroupedRadioItems options={stageOptions} />
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </Property>
        <Property label={t("columns.importance")}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={archived}>
              <button
                type="button"
                aria-label={t("importance.change")}
                className="hover:bg-accent transition-colors focus-visible:ring-ring -mx-2 flex min-h-9 w-[calc(100%+1rem)] flex-wrap items-center gap-x-3 rounded-md px-2 text-start outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50"
              >
                <ScoreMeter
                  value={importance}
                  label={t("columns.importance")}
                />
                <span className="text-muted-foreground text-xs">
                  {importanceNote}
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
              <DropdownMenuRadioGroup
                value={
                  contact.score?.importanceSource &&
                  contact.score.importanceSource !== "JEV" &&
                  importance !== null
                    ? String(importance)
                    : ""
                }
                onValueChange={(value) =>
                  void setImportance(contact, value ? Number(value) : null)
                }
              >
                {IMPORTANCE_LEVELS.map((level) => (
                  <DropdownMenuRadioItem
                    key={level.id}
                    value={String(level.value)}
                  >
                    {t(`importance.${level.id}`)}
                  </DropdownMenuRadioItem>
                ))}
                <DropdownMenuRadioItem value="">
                  {t("importance.auto")}
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </Property>
        <Property label={t("columns.familiarity")}>
          <span className="flex min-h-9 flex-wrap items-center gap-x-3">
            <ScoreMeter
              value={contact.score?.familiarity ?? 0}
              label={t("columns.familiarity")}
            />
            <span className="text-muted-foreground text-xs">
              {t("importance.familiarityHint")}
            </span>
          </span>
        </Property>
        {contact.knownBy.length ? (
          <Property label={t("columns.knownBy")}>
            <ul className="grid gap-1 py-1.5">
              {contact.knownBy.map((person) => (
                <li
                  key={person.id}
                  className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm"
                >
                  <PersonAvatar person={person} />
                  <span className="truncate">
                    {person.id === meId ? t("toolbar.me") : person.name}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {knownByDetail(person, person.id === meId, t)}
                  </span>
                </li>
              ))}
            </ul>
          </Property>
        ) : null}
        {connections.length ? (
          <Property label={t("panel.connectedVia")}>
            <span className="flex min-h-9 flex-wrap items-center gap-1.5">
              {connections.map((type) => (
                <span
                  key={type}
                  className="text-foreground rounded-md border px-2 py-0.5 text-xs"
                >
                  {t(`channelTypes.${type}`)}
                </span>
              ))}
            </span>
          </Property>
        ) : null}
        <Property label={t("columns.lists")}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={archived}>
              <button
                ref={listsTrigger}
                type="button"
                aria-label={t("panel.changeLists")}
                className="hover:bg-accent transition-colors focus-visible:ring-ring -mx-2 flex min-h-9 w-[calc(100%+1rem)] flex-wrap items-center gap-1 rounded-md px-2 py-1.5 text-sm outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50"
              >
                {contact.lists.length ? (
                  contact.lists.map((list) => (
                    <ListChip
                      key={list.id}
                      name={list.name}
                      color={list.color}
                      automatic={list.addedAutomatically}
                      saving={isSaving(contact.id, list.id)}
                    />
                  ))
                ) : (
                  <span className="text-muted-foreground">
                    {t("panel.addToList")}
                  </span>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
              <DropdownMenuLabel>{t("panel.manualLists")}</DropdownMenuLabel>
              {manualLists.map((list) => (
                <ListOption
                  key={list.id}
                  list={list}
                  membership={contact.lists.find(({ id }) => id === list.id)}
                  saving={isSaving(contact.id, list.id)}
                  onToggle={(on) => void toggleList(contact, list, on)}
                />
              ))}
              {manualLists.length === 0 ? (
                <p className="text-muted-foreground px-2 py-1.5 text-sm">
                  {t("panel.noManualLists")}
                </p>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setCreatingList(true)}>
                <Plus aria-hidden className="size-4" />
                {t("panel.newList")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {creatingList ? (
            <ContactListDialog
              onCloseAutoFocus={(event) => {
                // Back to the Lists button, which opened it through its menu.
                event.preventDefault();
                listsTrigger.current?.focus();
              }}
              onClose={() => setCreatingList(false)}
              onSaved={(list) => {
                setCreatingList(false);
                void addToNewList(list);
              }}
            />
          ) : null}
        </Property>
        <Property label={t("columns.organization")}>
          <InlineField
            label={t("columns.organization")}
            value={contact.organization ?? ""}
            placeholder={t("panel.empty")}
            maxLength={200}
            onSave={(organization) =>
              save({ organization: organization || null })
            }
          />
        </Property>
        <Property label={t("columns.role")}>
          <InlineField
            label={t("columns.role")}
            value={contact.role ?? ""}
            placeholder={t("panel.empty")}
            maxLength={200}
            onSave={(role) => save({ role: role || null })}
          />
        </Property>
        <Property label={t("panel.location")}>
          <InlineField
            label={t("panel.location")}
            value={contact.location ?? ""}
            placeholder={t("panel.empty")}
            maxLength={200}
            onSave={(location) => save({ location: location || null })}
          />
        </Property>
      </dl>

      <ChannelsSection contact={contact} onOpenContact={onOpenContact} />

      <Section title={t("panel.nextStepTitle")}>
        <dl className="grid gap-1">
          <Property label={t("panel.nextStep")}>
            <InlineField
              label={t("panel.nextStep")}
              value={contact.nextStep ?? ""}
              placeholder={t("panel.nextStepPlaceholder")}
              maxLength={500}
              onSave={(nextStep) => save({ nextStep: nextStep || null })}
            />
          </Property>
          <Property label={t("columns.followUp")}>
            <div className="flex items-center gap-2">
              <InlineField
                label={t("columns.followUp")}
                type="date"
                value={contact.followUpAt ?? ""}
                display={
                  contact.followUpAt
                    ? format.dateTime(
                        new Date(`${contact.followUpAt}T00:00:00Z`),
                        { dateStyle: "medium", timeZone: "UTC" },
                      )
                    : undefined
                }
                placeholder={t("panel.noFollowUp")}
                displayClassName={cn("tabular-nums", due && "text-foreground")}
                onSave={(followUpAt) =>
                  save({ followUpAt: followUpAt || null })
                }
              />
              {due ? (
                <span className="text-foreground shrink-0 text-xs">
                  {t("grid.due")}
                </span>
              ) : null}
            </div>
          </Property>
        </dl>
      </Section>

      <Section title={t("panel.about")}>
        <div className="grid gap-4">
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs font-medium">
              {t("panel.summary")}
            </span>
            <InlineField
              multiline
              label={t("panel.summary")}
              value={contact.summary ?? ""}
              placeholder={t("panel.summaryPlaceholder")}
              maxLength={4000}
              onSave={(summary) => save({ summary: summary || null })}
            />
          </div>
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs font-medium">
              {t("panel.whyInteresting")}
            </span>
            <InlineField
              multiline
              label={t("panel.whyInteresting")}
              value={contact.whyInteresting ?? ""}
              placeholder={t("panel.whyPlaceholder")}
              maxLength={2000}
              onSave={(whyInteresting) =>
                save({ whyInteresting: whyInteresting || null })
              }
            />
          </div>
        </div>
      </Section>
    </fieldset>
  );
}

/** When an archived contact was archived, and the one thing to do: Restore. */
function ArchivedNotice({ contact }: { contact: ContactDetail }) {
  const t = useTranslations("App.Contacts");
  const format = useFormatter();
  const restore = useContactArchive({ restore: true });
  const [restoring, setRestoring] = useState(false);
  async function handleRestore() {
    setRestoring(true);
    try {
      // The panel stays open on the contact, now live again.
      await restore(contact, () => {});
    } finally {
      setRestoring(false);
    }
  }
  return (
    <div className="px-6 pt-6 pe-14">
      <Alert className="border-border bg-muted">
        <Archive aria-hidden className="size-4" />
        <AlertDescription className="grid gap-2">
          <p className="text-foreground text-sm">
            {t("panel.archivedOn", {
              date: format.dateTime(new Date(contact.archivedAt ?? 0), {
                day: "numeric",
                month: "short",
                year: "numeric",
              }),
            })}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="text-foreground w-fit"
            loading={restoring}
            onClick={() => void handleRestore()}
          >
            <ArchiveRestore aria-hidden className="size-4" />
            {t("panel.restore")}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function MergeBanner({
  contact,
  onOpenContact,
  onMerge,
}: {
  contact: ContactDetail;
  onOpenContact: (id: string) => void;
  onMerge: (contacts: Contact[]) => void;
}) {
  const t = useTranslations("App.Contacts.panel");
  const duplicates = useQuery({
    queryKey: [...CONTACT_DUPLICATES_KEY, "contact", contact.id],
    queryFn: () => contactsService.duplicates({ contactId: contact.id }),
  });
  const group = duplicates.data?.find((item) =>
    item.contacts.some((entry) => entry.id === contact.id),
  );
  const others =
    group?.contacts.filter((entry) => entry.id !== contact.id) ?? [];
  if (!group || !others.length) return null;
  return (
    <div className="px-6 pb-5">
      <Alert className="border-border bg-muted">
        <GitMerge aria-hidden className="size-4" />
        <AlertDescription className="grid gap-2">
          <p className="text-foreground text-sm">
            {t("duplicate")}{" "}
            {others.map((other, index) => (
              <span key={other.id}>
                {index > 0 ? ", " : null}
                <button
                  type="button"
                  className="font-medium underline underline-offset-4"
                  onClick={() => onOpenContact(other.id)}
                >
                  {other.name}
                </button>
                {other.organization ? ` · ${other.organization}` : null}
              </span>
            ))}
          </p>
          <Button
            size="sm"
            variant="outline"
            className="w-fit"
            onClick={() => onMerge(group.contacts)}
          >
            <GitMerge aria-hidden className="size-4" />
            {t("reviewMerge")}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function ChannelsSection({
  contact,
  onOpenContact,
}: {
  contact: ContactDetail;
  onOpenContact: (id: string) => void;
}) {
  const t = useTranslations("App.Contacts");
  const cache = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [type, setType] = useState<ContactChannelType>("EMAIL");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [takenBy, setTakenBy] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    if (!value.trim()) return;
    setPending(true);
    setError("");
    setTakenBy(null);
    try {
      const saved = await contactsService.addChannel(contact.id, {
        type,
        value: value.trim(),
        source: "MANUAL",
      });
      writeContact(cache, saved);
      await refreshContacts(cache, contact.id);
      setValue("");
      setAdding(false);
    } catch (caught) {
      const failure = coreErrorOf(caught);
      if (failure.kind === "contact_channel_taken" && failure.existingContactId)
        setTakenBy(failure.existingContactId);
      setError(failure.message ?? t("errors.saveFailed"));
    } finally {
      setPending(false);
    }
  }

  async function remove(channelId: string) {
    try {
      await contactsService.removeChannel(contact.id, channelId);
      await refreshContacts(cache, contact.id);
    } catch (caught) {
      toast.error(coreErrorOf(caught).message ?? t("errors.saveFailed"));
    }
  }

  function copy(id: string, text: string) {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(id);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  return (
    <Section
      title={t("panel.channels")}
      action={
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          aria-expanded={adding}
          onClick={() => setAdding(!adding)}
        >
          <Plus aria-hidden className="size-4" />
          {t("panel.addChannel")}
        </Button>
      }
    >
      <ul className="-mx-2 grid gap-0.5">
        {sortChannels(contact.channels).map((channel) => {
          const href = channelHref(channel);
          const label = channelLabel(channel);
          const primary =
            channel.isPrimary &&
            contact.channels.filter((item) => item.type === channel.type)
              .length > 1;
          return (
            <li
              key={channel.id}
              className="group/channel hover:bg-accent transition-colors flex min-h-10 items-center gap-3 rounded-md px-2"
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    role="img"
                    tabIndex={0}
                    aria-label={t("panel.channelSource", {
                      type: t(`channelTypes.${channel.type}`),
                      source: t(`sources.${channel.source}`),
                    })}
                    className="text-muted-foreground focus-visible:ring-ring flex size-6 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2"
                  >
                    <ChannelIcon type={channel.type} />
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {t(`channelTypes.${channel.type}`)} ·{" "}
                  {t(`sources.${channel.source}`)}
                  {channel.verified ? ` · ${t("panel.verified")}` : ""}
                </TooltipContent>
              </Tooltip>
              <span className="min-w-0 flex-1">
                {href ? (
                  <a
                    href={href}
                    target={href.startsWith("http") ? "_blank" : undefined}
                    rel="noopener noreferrer"
                    className="hover:decoration-foreground block truncate text-sm underline decoration-transparent underline-offset-4"
                  >
                    {label}
                  </a>
                ) : (
                  <span className="block truncate text-sm">{label}</span>
                )}
                {channel.label || primary ? (
                  <span className="text-muted-foreground block truncate text-xs">
                    {[primary ? t("panel.primary") : null, channel.label]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                ) : null}
              </span>
              {channel.sourceUrl ? (
                <a
                  href={channel.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t("panel.openSource")}
                  className="text-muted-foreground hover:text-foreground flex size-10 items-center justify-center rounded-md md:size-8"
                >
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              ) : null}
              <div className="flex shrink-0 opacity-100 transition-opacity md:opacity-0 md:group-focus-within/channel:opacity-100 md:group-hover/channel:opacity-100">
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-muted-foreground size-10 md:size-8"
                  aria-label={t("panel.copyChannel", { value: label })}
                  onClick={() => copy(channel.id, channel.value)}
                >
                  {copied === channel.id ? (
                    <Check aria-hidden className="size-4" />
                  ) : (
                    <Copy aria-hidden className="size-4" />
                  )}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-muted-foreground size-10 md:size-8"
                  aria-label={t("panel.removeChannel", { value: label })}
                  onClick={() => void remove(channel.id)}
                >
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {contact.channels.length === 0 && !adding ? (
        <p className="text-muted-foreground text-sm">{t("panel.noChannels")}</p>
      ) : null}
      {adding ? (
        <form onSubmit={handleAdd} className="mt-3 grid gap-2">
          <div className="flex items-center gap-2">
            <ChannelTypeSelect
              value={type}
              label={t("panel.channelType")}
              onChange={setType}
            />
            <Input
              aria-label={t("panel.channelValue")}
              value={value}
              autoFocus
              autoComplete="off"
              placeholder={t(`addDialog.placeholders.${type}`)}
              aria-invalid={!!error}
              onChange={(event) => setValue(event.target.value)}
            />
            <Button type="submit" loading={pending}>
              {t("panel.add")}
            </Button>
          </div>
          {error ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="text-foreground">
                {error}
              </p>
              {takenBy ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenContact(takenBy)}
                >
                  {t("addDialog.openExisting")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </form>
      ) : null}
    </Section>
  );
}

function TimelineSection({ contact }: { contact: ContactDetail }) {
  const t = useTranslations("App.Contacts.panel");
  const format = useFormatter();
  const timeline = useInfiniteQuery({
    queryKey: ["contact-timeline", contact.id, "interactions"],
    queryFn: ({ pageParam }) =>
      contactsService.interactions(contact.id, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = timeline.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Section
      title={t("timeline")}
      action={
        contact.interactionCount ? (
          <span className="text-muted-foreground text-xs tabular-nums">
            {t("interactionCount", { count: contact.interactionCount })}
          </span>
        ) : null
      }
    >
      {timeline.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("noInteractions")}</p>
      ) : (
        <ol className="relative grid gap-4 before:bg-border before:absolute before:inset-y-2 before:start-3 before:w-px">
          {items.map((interaction) => {
            const Icon = INTERACTION_ICONS[interaction.channel];
            const when = new Date(interaction.occurredAt);
            return (
              <li key={interaction.id} className="relative flex gap-3">
                <span className="bg-background text-muted-foreground relative flex size-6 shrink-0 items-center justify-center rounded-full border">
                  <Icon aria-hidden className="size-3" />
                </span>
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="text-sm leading-5">{interaction.summary}</p>
                  <p className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
                    <time
                      dateTime={when.toISOString()}
                      title={format.dateTime(when, "dateTimeShort")}
                      className="tabular-nums"
                    >
                      {format.dateTime(when, {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </time>
                    <span aria-hidden>·</span>
                    {interaction.user ? (
                      <span className="inline-flex items-center gap-1">
                        <PersonAvatar
                          person={interaction.user}
                          className="size-4"
                        />
                        {interaction.user.name}
                      </span>
                    ) : interaction.sokoBot ? (
                      <span className="inline-flex items-center gap-1">
                        <Bot aria-hidden className="size-3.5" />
                        {interaction.sokoBot.name ?? t("sokoBot")}
                      </span>
                    ) : null}
                    <span aria-hidden>·</span>
                    <span>
                      {t(`interactionChannels.${interaction.channel}`)}
                    </span>
                    {interaction.sourceUrl ? (
                      <>
                        <span aria-hidden>·</span>
                        <a
                          href={interaction.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-foreground inline-flex items-center gap-1 underline underline-offset-4"
                        >
                          {t("source")}
                          <ExternalLink aria-hidden className="size-3" />
                        </a>
                      </>
                    ) : null}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {timeline.hasNextPage ? (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground mt-3"
          loading={timeline.isFetchingNextPage}
          onClick={() => void timeline.fetchNextPage()}
        >
          {t("showMore")}
        </Button>
      ) : null}
    </Section>
  );
}

/** Where an UPDATED entry's values came from, as recorded with them. */
function changeSources(entry: ContactActivity): string[] {
  return Object.values(entry.changes).flatMap((change) =>
    typeof change === "object" && change !== null && "source" in change
      ? [String(change.source)]
      : [],
  );
}

/** Channels that mean someone on the team is connected to them, in order. */
const CONNECTION_TYPES = [
  "EMAIL",
  "SLACK",
  "X",
  "LINKEDIN",
  "TELEGRAM",
  "WHATSAPP",
  "GITHUB",
] as const satisfies readonly ContactChannelType[];

/** A change the background classifier made, recorded with its model source. */
function isAutomatic(entry: ContactActivity): boolean {
  return changeSources(entry).some((source) =>
    source.startsWith("enrichment:"),
  );
}

/** The page an Enrich read a change from. */
function webSourceUrl(entry: ContactActivity): string | null {
  if (!changeSources(entry).some((source) => source.startsWith("web:")))
    return null;
  for (const change of Object.values(entry.changes))
    if (
      typeof change === "object" &&
      change !== null &&
      "sourceUrls" in change &&
      Array.isArray(change.sourceUrls) &&
      typeof change.sourceUrls[0] === "string"
    )
      return change.sourceUrls[0];
  return null;
}

function activityText(
  entry: ContactActivity,
  t: ReturnType<typeof useTranslations<"App.Contacts">>,
): string {
  const who = isAutomatic(entry)
    ? t("panel.classifier")
    : (entry.user?.name ?? entry.sokoBot?.name ?? t("panel.sokoBot"));
  if (entry.kind === "UPDATED") {
    const fields = Object.keys(entry.changes)
      .map((field) =>
        t.has(`panel.fields.${field}`) ? t(`panel.fields.${field}`) : field,
      )
      .join(", ");
    return webSourceUrl(entry)
      ? t("panel.activity.WEB", { who, fields })
      : t("panel.activity.UPDATED", { who, fields });
  }
  if (entry.kind === "MERGED") {
    const names = Array.isArray(entry.changes.mergedNames)
      ? entry.changes.mergedNames.join(", ")
      : "";
    return t("panel.activity.MERGED", { who, names });
  }
  return t(`panel.activity.${entry.kind}`, { who });
}

function ActivitySection({ contact }: { contact: ContactDetail }) {
  const t = useTranslations("App.Contacts");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const activity = useInfiniteQuery({
    queryKey: ["contact-timeline", contact.id, "activity"],
    queryFn: ({ pageParam }) =>
      contactsService.activity(contact.id, pageParam ?? undefined),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = activity.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Section title={t("panel.activityTitle")}>
      {activity.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <ul className="grid gap-2.5">
          {items.map((entry) => (
            <li
              key={entry.id}
              className="text-muted-foreground flex items-start gap-2 text-xs"
            >
              {isAutomatic(entry) ? (
                <Zap aria-hidden className="size-4 shrink-0" />
              ) : entry.user ? (
                <PersonAvatar person={entry.user} className="size-4" />
              ) : (
                <Bot aria-hidden className="size-4 shrink-0" />
              )}
              <span className="min-w-0 flex-1">
                <span className="text-foreground">
                  {activityText(entry, t)}
                </span>
                {" · "}
                <time dateTime={new Date(entry.createdAt).toISOString()}>
                  {/* An edit made since `now` last ticked reads "now", not "in 8 seconds". */}
                  {format.relativeTime(
                    Math.min(
                      new Date(entry.createdAt).getTime(),
                      now.getTime(),
                    ),
                    now,
                  )}
                </time>
                <WebSource url={webSourceUrl(entry)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {activity.hasNextPage ? (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground mt-3"
          loading={activity.isFetchingNextPage}
          onClick={() => void activity.fetchNextPage()}
        >
          {t("panel.showMore")}
        </Button>
      ) : null}
    </Section>
  );
}

/** Documents that tag this contact with an @ mention, newest edit first. */
function DocumentsSection({ contact }: { contact: ContactDetail }) {
  const t = useTranslations("App.Contacts.panel");
  const format = useFormatter();
  const workspaceId = useContactWorkspaceId();
  const documents = useQuery({
    queryKey: ["contact-documents", contact.id, workspaceId],
    queryFn: () => contactsService.documents(contact.id),
  });
  return (
    <Section title={t("documentsTitle")}>
      {documents.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : documents.error ? (
        <p className="text-muted-foreground text-sm">{t("documentsFailed")}</p>
      ) : documents.data.length === 0 ? (
        <>
          <p className="text-muted-foreground text-sm">
            {t("documentsEmpty", { name: contact.name })}
          </p>
          <p className="text-muted-foreground mt-3 text-xs">
            {t("documentsLag")}
          </p>
        </>
      ) : (
        <ul className="grid gap-1">
          {documents.data.map((document) => (
            // min-w-0: a grid item is as wide as its content otherwise, so
            // a long name would push the date and chevron out of the panel.
            <li key={document.id} className="min-w-0">
              <Link
                href={`/documents/${document.id}`}
                className="hover:bg-quinary focus-visible:ring-ring group -mx-2 flex min-h-10 items-center gap-2 rounded-md px-2 text-sm outline-none focus-visible:ring-2"
              >
                <FileText
                  aria-hidden
                  className="text-muted-foreground size-4 shrink-0"
                />
                <span className="min-w-0 flex-1 truncate">{document.name}</span>
                <time
                  className="text-muted-foreground shrink-0 text-xs"
                  dateTime={new Date(document.updatedAt).toISOString()}
                >
                  {format.dateTime(new Date(document.updatedAt), {
                    dateStyle: "medium",
                  })}
                </time>
                <ChevronRight
                  aria-hidden
                  className="text-muted-foreground group-hover:text-foreground size-4 shrink-0"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function WebSource({ url }: { url: string | null }) {
  const t = useTranslations("App.Contacts.panel");
  if (!url) return null;
  return (
    <>
      {" · "}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="hover:text-foreground inline-flex items-center gap-1 underline underline-offset-4"
      >
        {t("source")}
        <ExternalLink aria-hidden className="size-3" />
      </a>
    </>
  );
}
