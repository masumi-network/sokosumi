"use client";

import type { MailboxMember } from "@sokosumi/core-client";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  useId,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  removeMailboxMemberAction,
  setMailboxMembersAction,
} from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";

type Access = MailboxMember["access"];
type Person = Pick<MailboxMember, "userId" | "name" | "email" | "image">;

const LEVELS: readonly Access[] = ["read", "reply"];

const displayName = (person: Person) => person.name || person.email;

interface MailboxRosterProps {
  mailboxId: string;
  mailboxName: string;
  members: MailboxMember[];
  /** Everyone in the organization, on the roster or not. */
  people: Person[];
}

export function MailboxRoster({
  mailboxId,
  mailboxName,
  members,
  people,
}: MailboxRosterProps) {
  const t = useTranslations("App.Mailboxes.Roster");
  const [open, setOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const onRoster = new Set(members.map((member) => member.userId));

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-medium">{t("title")}</h2>
          <p className="text-muted-foreground max-w-prose text-sm">
            {t("description")}
          </p>
        </div>
        <Button
          ref={addButton}
          type="button"
          variant="primary"
          onClick={() => setOpen(true)}
        >
          {t("add")}
        </Button>
      </div>
      {members.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("empty")}</p>
      ) : (
        <ul className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>
          {members.map((member) => (
            <RosterRow
              key={member.userId}
              mailboxId={mailboxId}
              member={member}
              // Its row is about to go, so focus moves to a control that stays.
              onRemoved={() => addButton.current?.focus()}
            />
          ))}
        </ul>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        {/* Portaled out of the layout's replay block, so it carries its own. */}
        <DialogContent
          data-sentry-block
          className="app-scrollbar max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto sm:max-w-lg"
        >
          <DialogHeader className="pr-6">
            <DialogTitle>{t("addTitle")}</DialogTitle>
            <DialogDescription>
              {t("addDescription", { name: mailboxName })}
            </DialogDescription>
          </DialogHeader>
          <AddMembersForm
            mailboxId={mailboxId}
            people={people.filter((person) => !onRoster.has(person.userId))}
            onDone={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}

function PersonLabel({ person }: { person: Person }) {
  return (
    <>
      <Avatar className="size-8 shrink-0">
        <AvatarImage src={person.image ?? undefined} alt="" />
        <AvatarFallback className="text-xs">
          {getInitials(displayName(person))}
        </AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1">
        <bdi className="block truncate text-sm font-medium">
          {displayName(person)}
        </bdi>
        <bdi className="text-muted-foreground block truncate text-xs">
          {person.email}
        </bdi>
      </span>
    </>
  );
}

function AccessSelect({
  value,
  onChange,
  disabled,
  ...trigger
}: {
  value: Access;
  onChange: (access: Access) => void;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
}) {
  const t = useTranslations("App.Mailboxes.access");
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const level = LEVELS.find((candidate) => candidate === next);
        if (level) onChange(level);
      }}
    >
      <SelectTrigger size="sm" {...trigger}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {LEVELS.map((level) => (
          <SelectItem key={level} value={level}>
            {t(level)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RosterRow({
  mailboxId,
  member,
  onRemoved,
}: {
  mailboxId: string;
  member: MailboxMember;
  onRemoved: () => void;
}) {
  const t = useTranslations("App.Mailboxes.Roster");
  const [access, setAccess] = useOptimistic(member.access);
  const [isSaving, startSaving] = useTransition();
  const [isRemoving, startRemoving] = useTransition();
  const name = displayName(member);

  function handleAccessChange(next: Access) {
    startSaving(async () => {
      setAccess(next);
      try {
        const result = await setMailboxMembersAction({
          mailboxId,
          userIds: [member.userId],
          access: next,
        });
        if (!result.ok || result.value.failedUserIds.length > 0)
          toast.error(t("error"));
      } catch {
        toast.error(t("error"));
      }
    });
  }

  function handleRemove() {
    startRemoving(async () => {
      try {
        const result = await removeMailboxMemberAction({
          mailboxId,
          userId: member.userId,
        });
        if (!result.ok) {
          toast.error(t("error"));
          return;
        }
        toast.success(t("removed", { name }));
        onRemoved();
      } catch {
        toast.error(t("error"));
      }
    });
  }

  return (
    <li className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-2 p-3")}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-48 flex-1 items-center gap-3">
          <PersonLabel person={member} />
        </div>
        <div className="flex items-center gap-1">
          <AccessSelect
            aria-label={t("accessFor", { name })}
            value={access}
            onChange={handleAccessChange}
            disabled={isSaving || isRemoving}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("remove", { name })}
            title={t("remove", { name })}
            loading={isRemoving}
            disabled={isSaving}
            onClick={handleRemove}
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>
      {member.gateOpen ? null : (
        <p className="text-muted-foreground text-xs">{t("gateClosed")}</p>
      )}
    </li>
  );
}

/** Mounted only while the dialog is open, so each visit starts empty. */
function AddMembersForm({
  mailboxId,
  people,
  onDone,
}: {
  mailboxId: string;
  people: Person[];
  onDone: () => void;
}) {
  const t = useTranslations("App.Mailboxes.Roster");
  const accessId = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [access, setAccess] = useState<Access>("read");
  const [isPending, startTransition] = useTransition();

  if (people.length === 0)
    return (
      <p className="text-muted-foreground py-6 text-center text-sm">
        {t("everyoneAdded")}
      </p>
    );

  const needle = query.trim().toLowerCase();
  const shown = people.filter((person) =>
    `${person.name} ${person.email}`.toLowerCase().includes(needle),
  );
  const allShownPicked =
    shown.length > 0 && shown.every((person) => picked.has(person.userId));

  function toggle(userIds: string[], on: boolean) {
    const next = new Set(picked);
    for (const userId of userIds) {
      if (on) next.add(userId);
      else next.delete(userId);
    }
    setPicked(next);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (picked.size === 0) return;
    const userIds = [...picked];
    startTransition(async () => {
      try {
        const result = await setMailboxMembersAction({
          mailboxId,
          userIds,
          access,
        });
        if (!result.ok) {
          toast.error(t("error"));
          return;
        }
        const failed = new Set(result.value.failedUserIds);
        const count = userIds.length - failed.size;
        if (count > 0) toast.success(t("added", { count }));
        if (failed.size > 0)
          toast.error(
            t("addFailed", {
              names: people
                .filter((person) => failed.has(person.userId))
                .map(displayName)
                .join(", "),
            }),
          );
        onDone();
      } catch {
        toast.error(t("error"));
      }
    });
  }

  return (
    <form className="flex min-w-0 flex-col gap-4" onSubmit={handleSubmit}>
      <Input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t("search")}
        aria-label={t("search")}
      />
      {shown.length === 0 ? (
        <p className="text-muted-foreground py-6 text-center text-sm">
          {t("noResults")}
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="self-end"
            onClick={() =>
              toggle(
                shown.map((person) => person.userId),
                !allShownPicked,
              )
            }
          >
            {allShownPicked ? t("clearAll") : t("selectAll")}
          </Button>
          <ul
            aria-label={t("people")}
            className="app-scrollbar max-h-72 overflow-y-auto"
          >
            {shown.map((person) => (
              <li key={person.userId}>
                <label className="hover:bg-accent flex min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-2">
                  <PersonLabel person={person} />
                  <Checkbox
                    className="shrink-0"
                    checked={picked.has(person.userId)}
                    onCheckedChange={(checked) =>
                      toggle([person.userId], checked === true)
                    }
                  />
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DialogFooter className="items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <Label htmlFor={accessId}>{t("accessLabel")}</Label>
          <AccessSelect id={accessId} value={access} onChange={setAccess} />
        </div>
        <Button
          type="submit"
          variant="primary"
          loading={isPending}
          disabled={picked.size === 0}
        >
          {t("submit", { count: picked.size })}
        </Button>
      </DialogFooter>
    </form>
  );
}
