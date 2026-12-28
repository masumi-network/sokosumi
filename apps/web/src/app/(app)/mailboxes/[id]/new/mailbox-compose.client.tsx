"use client";

import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, type KeyboardEvent, useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useMailboxDraftAutosave } from "@/hooks/effects/use-mailbox-draft-autosave";
import {
  type OpenedMailboxDraft,
  saveMailboxDraftAction,
  sendMailboxEmailAction,
} from "@/lib/actions/mailbox/action";
import { cn } from "@/lib/utils";
import {
  AddressField,
  type AddressList,
  addressesOf,
  CopyFields,
  completeOf,
  copiesOf,
  listOf,
  MAX_RECIPIENTS,
} from "../address-fields.client";
import { EmailFilesField, useEmailFiles } from "../email-files.client";
import { listHref, listQuery } from "../list-query";
import {
  DiscardDraft,
  DraftLost,
  DraftStatus,
  isEditable,
  ReadOnlyDraft,
} from "../saved-draft.client";
import { useDraftSend } from "../use-draft-send";

interface MailboxComposeProps {
  mailboxId: string;
  from: string;
  canAttach: boolean | undefined;
  /** The saved draft the address names, or why it cannot be shown. */
  saved?: OpenedMailboxDraft | "gone" | "failed";
}

/** The draft of an open form belongs to whoever has it open. */
const OWN = { editor: null, isMine: true };

const draftsHref = (mailboxId: string) =>
  listHref(mailboxId, listQuery("drafts"));

/**
 * A new plain-text email. Inline on its own page, so session
 * replay keeps skipping it (the layout's `data-sentry-block`).
 */
export function MailboxCompose(props: MailboxComposeProps) {
  const { saved } = props;
  const [{ round, done }, setDone] = useState<{
    round: number;
    done?: MailboxComposeProps["saved"];
  }>({ round: 0 });
  // Next.js can bring this page back as it was left: a sent, closed or
  // discarded email must not come with it. Opened again, `saved` is a new one.
  const isDone = saved !== undefined && saved === done;
  return (
    <ComposeDraft
      key={`${round}-${isDone}`}
      {...props}
      saved={isDone ? undefined : saved}
      onDone={() => setDone({ round: round + 1, done: saved })}
    />
  );
}

/** The form, or first the saved draft that cannot be edited as it is. */
function ComposeDraft({
  saved,
  ...props
}: MailboxComposeProps & { onDone: () => void }) {
  const t = useTranslations("App.Mailboxes.Draft");
  const tCompose = useTranslations("App.Mailboxes.Compose");
  const router = useRouter();
  const draft = typeof saved === "object" ? saved : undefined;
  // Stays what it is while the page refreshes: the form has the newer text.
  const [editing, setEditing] = useState(
    draft && isEditable(draft) ? draft : undefined,
  );
  if (editing || !saved) return <ComposeForm {...props} opened={editing} />;

  function leave() {
    props.onDone();
    router.push(draftsHref(props.mailboxId));
  }
  const close = (
    <Button type="button" size="sm" variant="ghost" onClick={leave}>
      {t("close")}
    </Button>
  );
  return (
    <div className={HOLDER_CLASS}>
      <div
        className={cn(
          HOLDER_ITEM_CLASS,
          "flex flex-col items-start gap-3 p-4 text-sm",
        )}
      >
        {draft ? (
          <ReadOnlyDraft
            mailboxId={props.mailboxId}
            draft={draft}
            discardTitle={tCompose("Discard.title")}
            onTaken={setEditing}
            onGone={leave}
            close={close}
          />
        ) : (
          <>
            <p role="status">
              {saved === "gone" ? t("alreadyGone") : t("openFailed")}
            </p>
            {close}
          </>
        )}
      </div>
    </div>
  );
}

function ComposeForm({
  mailboxId,
  from,
  canAttach,
  opened,
  onDone,
}: Omit<MailboxComposeProps, "saved"> & {
  opened: OpenedMailboxDraft | undefined;
  onDone: () => void;
}) {
  const t = useTranslations("App.Mailboxes.Compose");
  const tFiles = useTranslations("App.Mailboxes.Files");
  const tDraft = useTranslations("App.Mailboxes.Draft");
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState({
    subject: opened?.subject ?? "",
    text: opened?.text ?? "",
  });
  const [lists, setLists] = useState<Record<"to" | "cc" | "bcc", AddressList>>({
    to: listOf(opened?.to ?? []),
    cc: listOf(opened?.cc ?? []),
    bcc: listOf(opened?.bcc ?? []),
  });
  const attached = useEmailFiles();
  const [isDiscarding, setIsDiscarding] = useState(false);
  /** Closing, once the draft is saved: no send or new text until then. */
  const [isKeeping, setIsKeeping] = useState(false);

  const to = addressesOf(lists.to);
  const count = Object.values(lists).flatMap(addressesOf).length;
  const hasContent =
    count > 0 ||
    attached.files.length > 0 ||
    Object.values(email).some((value) => value.trim());
  const isComplete =
    to.length > 0 &&
    count <= MAX_RECIPIENTS &&
    Object.values(email).every((value) => value.trim());
  const {
    send,
    next,
    notice,
    refused,
    isPending,
    isLocked: isSending,
  } = useDraftSend(
    async (draft) => {
      const version = await autosave.settle(attached.files);
      const isSaved = version !== null && version.revision > 0;
      // The draft has its files: only a change of them goes out again.
      const files =
        isSaved && !version.replaceFiles ? [] : await attached.read();
      if (!files) return "stopped";
      if (!version) {
        toast.error(tDraft("unsettled"));
        return "stopped";
      }
      const result = await sendMailboxEmailAction({
        mailboxId,
        to,
        ...copiesOf(lists.cc, lists.bcc),
        ...email,
        ...draft,
        ...(files.length > 0 && { files }),
        ...(isSaved && {
          savedDraft: {
            id: version.id,
            revision: version.revision,
            ...(version.replaceFiles && { replaceFiles: true }),
          },
        }),
      });
      if (
        !result.ok &&
        (result.error.kind ===
          CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_CHANGED ||
          result.error.kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE)
      ) {
        autosave.refused(result.error);
        return "stopped";
      }
      return result;
    },
    () => {
      autosave.stop();
      toast.success(t("sent"));
      // Whoever opened something else meanwhile stays there.
      if (window.location.pathname === `/mailboxes/${mailboxId}/new`)
        router.replace(`/mailboxes/${mailboxId}?folder=sent`);
      onDone();
    },
  );

  const autosave = useMailboxDraftAutosave({
    fields: {
      to: completeOf(lists.to),
      cc: completeOf(lists.cc),
      bcc: completeOf(lists.bcc),
      ...email,
    },
    files: attached.files,
    isPaused: isSending,
    save: ({ to, cc, bcc, ...content }, { id: draftId, ...version }) =>
      saveMailboxDraftAction({
        mailboxId,
        draftId,
        ...(to?.length && { to }),
        ...(cc?.length && { cc }),
        ...(bcc?.length && { bcc }),
        ...content,
        ...version,
      }),
    onLeave(isSaved) {
      if (!isSaved) toast.error(tDraft("notSavedOnLeave"));
    },
    opened,
  });
  // No longer this form's to save or delete, only to read.
  const isLost = autosave.conflict !== null;
  const isLocal = isLost || isSending;
  const isLocked = isLocal || isKeeping;
  const canDiscard = hasContent || autosave.isSaved;

  const leave = (list?: "drafts") =>
    router.push(list ? draftsHref(mailboxId) : `/mailboxes/${mailboxId}`);

  /** Leaves the email and keeps its draft; stays when that did not work. */
  async function handleKeep() {
    setIsKeeping(true);
    const isSaved = await autosave.flush().finally(() => setIsKeeping(false));
    if (!isSaved) {
      toast.error(tDraft("closeFailed"));
      return;
    }
    autosave.stop();
    onDone();
    leave("drafts");
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    handleSend();
  }

  function handleSend() {
    if (!isPending && !isKeeping && !isLost && isComplete) void send();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    // "Send anyway" goes past a warning, so it takes the button.
    if (event.repeat || next === "sendAnyway") return;
    if (event.currentTarget.reportValidity()) handleSend();
  }

  const field = (name: keyof typeof email) => ({
    id: `${id}-${name}`,
    required: true,
    value: email[name],
    readOnly: isLocked,
    onChange: (event: { target: { value: string } }) =>
      setEmail({ ...email, [name]: event.target.value }),
  });

  return (
    <div className={HOLDER_CLASS}>
      <form
        onSubmit={handleSubmit}
        onKeyDown={handleKeyDown}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) void autosave.flush();
        }}
        className={cn(HOLDER_ITEM_CLASS, "flex flex-col gap-4 p-4 *:max-w-3xl")}
      >
        <p className="text-sm [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">{t("from")}</span>{" "}
          <bdi>{from}</bdi>
        </p>
        <EmailFilesField
          attached={attached}
          canAttach={canAttach}
          isLocked={isLocked}
          kept={{
            files: autosave.keptFiles,
            onRemove: autosave.removeKeptFiles,
          }}
          send={
            isLost ? null : (
              <Button
                type="submit"
                variant="primary"
                aria-keyshortcuts={
                  next === "sendAnyway" ? undefined : "Meta+Enter Control+Enter"
                }
                loading={isPending}
                disabled={!isComplete || isKeeping}
              >
                {t(next)}
              </Button>
            )
          }
          cancel={
            <>
              {canDiscard && (isKeeping || !isLocked) ? (
                <Button
                  type="button"
                  variant="ghost"
                  loading={isKeeping}
                  onClick={() => void handleKeep()}
                >
                  {tDraft("close")}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                disabled={isPending || isKeeping}
                onClick={() => (canDiscard ? setIsDiscarding(true) : leave())}
              >
                {t("discard")}
              </Button>
              <DraftStatus autosave={autosave} />
            </>
          }
        >
          <AddressField
            id={`${id}-to`}
            label={t("to")}
            list={lists.to}
            onChange={(list) => setLists({ ...lists, to: list })}
            isLocked={isLocked}
            isRequired
            autoFocus
          />
          <CopyFields
            cc={lists.cc}
            bcc={lists.bcc}
            onChange={(changed) => setLists({ ...lists, ...changed })}
            count={count}
            isLocked={isLocked}
          />
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-subject`}>{t("subject")}</Label>
            <Input
              {...field("subject")}
              dir="auto"
              autoComplete="off"
              maxLength={2_000}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-text`}>{t("message")}</Label>
            <Textarea
              {...field("text")}
              dir="auto"
              maxLength={50_000}
              rows={12}
            />
          </div>
          {notice ? (
            <p role="alert" className="text-destructive text-sm">
              {notice === "recipientInvalid"
                ? t(notice, {
                    count: refused.length,
                    addresses: refused.join(", "),
                  })
                : notice === "refused" || notice === "tooLarge"
                  ? tFiles(notice)
                  : t(notice)}
            </p>
          ) : null}
          <DraftLost mailboxId={mailboxId} autosave={autosave} />
        </EmailFilesField>
      </form>
      {/* Outside the form: its keys must not send. */}
      <DiscardDraft
        mailboxId={mailboxId}
        draft={isLocal || !autosave.isSaved ? null : OWN}
        isOpen={isDiscarding}
        onOpenChange={setIsDiscarding}
        title={t("Discard.title")}
        onDiscarded={() => {
          autosave.stop();
          onDone();
          leave(opened && "drafts");
        }}
        settle={async () =>
          isLocal ? { id, revision: 0 } : autosave.settle(attached.files)
        }
        // No trigger to return to: "Keep writing" means the text.
        onCloseAutoFocus={() => document.getElementById(`${id}-text`)?.focus()}
      />
    </div>
  );
}
