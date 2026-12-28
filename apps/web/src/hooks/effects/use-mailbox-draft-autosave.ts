"use client";

import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  MailboxRefusal,
  OpenedMailboxDraft,
} from "@/lib/actions/mailbox/action";
import { useEventListener } from "./use-event-listener";
import { useLatestRef } from "./use-latest-ref";
import { useScheduledTimeout } from "./use-scheduled-timeout";

const PAUSE_MS = 3_000;
const AT_MOST_MS = 15_000;
const RETRY_MS = 15_000;

/** What a form holds, as Core takes it. */
export interface DraftFields {
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text: string;
}

export interface DraftVersion {
  id: string;
  /** 0 before the first save. */
  revision: number;
  /** Set when `files` are to replace the ones the draft has. */
  replaceFiles?: true;
  files?: File[];
}

type SaveResult =
  | { ok: true; value: { revision: number } }
  | { ok: false; error: MailboxRefusal };

type KeptFile = OpenedMailboxDraft["files"][number];

/** One open form's draft, as far as Core confirmed it. */
interface Saved {
  id: string;
  revision: number;
  /** The fields and files the last save had. */
  key: string;
  files: File[] | undefined;
  /** The draft's own files, which this page cannot read. */
  kept: KeptFile[];
  /** A save may have happened without an answer, so `revision` may be old. */
  isUnconfirmed: boolean;
  /** Someone else's version, or one from another window: nothing is saved over it. */
  conflict: MailboxRefusal["draft"] | null;
  status: "idle" | "saving" | "saved" | "failed" | "gone";
}

const keyOf = (fields: DraftFields) => JSON.stringify(fields);

const isSameFiles = (files: File[], saved: File[] | undefined) =>
  files.length === saved?.length &&
  files.every((file, index) => file === saved[index]);

const isUnsaved = (saved: Saved, fields: DraftFields, files: File[]) =>
  keyOf(fields) !== saved.key ||
  (saved.kept.length === 0 && !isSameFiles(files, saved.files));

function start(fields: DraftFields, opened?: OpenedMailboxDraft): Saved {
  return {
    id: opened?.id ?? crypto.randomUUID(),
    revision: opened?.revision ?? 0,
    key: keyOf(fields),
    files: [],
    kept: opened?.files ?? [],
    isUnconfirmed: false,
    conflict: null,
    status: "idle",
  };
}

/** The forms on screen. A thread's menu asks them before it leaves the thread. */
const openForms = new Set<() => Promise<boolean>>();

/** Saves what is typed on this page; false when some of it could not be saved. */
export async function saveOpenDrafts(): Promise<boolean> {
  const saved = await Promise.all([...openForms].map((save) => save()));
  return saved.every(Boolean);
}

/**
 * Keeps the server's saved draft in step with an open form: some seconds after
 * typing stops and when the form goes away. One save at a time, each with the
 * revision the one before it returned.
 */
export function useMailboxDraftAutosave({
  fields,
  files,
  isPaused,
  save,
  onLeave,
  opened,
}: {
  /** Null while the form is closed. */
  fields: DraftFields | null;
  files: File[];
  /** While an email is on its way, or may be. */
  isPaused: boolean;
  /** Null when drafts cannot be saved here. */
  save:
    | ((fields: DraftFields, version: DraftVersion) => Promise<SaveResult>)
    | null;
  /** An open form went away, with everything in it saved or not. */
  onLeave: (isSaved: boolean) => void;
  /** The saved draft the form starts with. */
  opened?: OpenedMailboxDraft;
}) {
  const [saved, setSaved] = useState<Saved>(() =>
    start(fields ?? { text: "" }, opened),
  );
  // The queue goes on between renders, so it reads and writes this one.
  const current = useRef(saved);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const unsavedSince = useRef<number | null>(null);
  const isShown = useRef(false);
  const isStopped = useRef(false);
  const timer = useScheduledTimeout();
  const latest = useLatestRef({ fields, files, isPaused, save });

  function update(change: Partial<Saved>) {
    current.current = { ...current.current, ...change };
    setSaved(current.current);
  }

  async function saveOnce(
    fields: DraftFields,
    files: File[],
  ): Promise<boolean> {
    const before = current.current;
    if (!isUnsaved(before, fields, files) && !before.isUnconfirmed) return true;
    const { save } = latest.current;
    if (!save || before.conflict) return false;
    unsavedSince.current = null;
    update({ status: "saving" });
    const replaces =
      before.kept.length === 0 && !isSameFiles(files, before.files);
    const result = await save(fields, {
      id: before.id,
      revision: before.revision,
      ...(replaces && { replaceFiles: true, files }),
    }).catch(() => null);
    if (result?.ok) {
      update({
        revision: result.value.revision,
        key: keyOf(fields),
        // Not `before.files`: the kept ones may have been removed meanwhile.
        files: before.kept.length === 0 ? files : current.current.files,
        isUnconfirmed: false,
        status: "saved",
      });
      return true;
    }
    return refused(result?.error, () => saveOnce(fields, files));
  }

  function refused(
    error: MailboxRefusal | undefined,
    again: () => Promise<boolean>,
  ): Promise<boolean> | boolean {
    const { draft, kind, status } = error ?? {};
    if (kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_CHANGED && draft) {
      // The save without an answer did happen.
      const { id, isUnconfirmed } = current.current;
      if (draft.isMine && draft.id === id && isUnconfirmed) {
        update({ revision: draft.revision, isUnconfirmed: false });
        return again();
      }
      update({ conflict: draft, status: "idle" });
      return false;
    }
    if (kind === CORE_API_ERROR_KINDS.MAILBOX_SAVED_DRAFT_GONE) {
      markGone();
      return false;
    }
    const mayHaveSaved = status === undefined || status >= 500;
    update({
      status: "failed",
      isUnconfirmed: current.current.isUnconfirmed || mayHaveSaved,
    });
    if ((mayHaveSaved || status === 429) && isShown.current)
      timer.schedule(() => void flush(), RETRY_MS);
    return false;
  }

  /** Sent or discarded elsewhere: what is typed next starts a new draft. */
  function markGone() {
    update({ ...start({ text: "" }), key: "", status: "gone" });
  }

  function enqueue(fields: DraftFields, files: File[]): Promise<boolean> {
    timer.cancel();
    const run = queue.current.then(() => saveOnce(fields, files));
    queue.current = run;
    return run;
  }

  /** Saves now; false when something typed is still unsaved. */
  function flush(): Promise<boolean> {
    const { fields, files, isPaused } = latest.current;
    return fields && !isPaused && !isStopped.current
      ? enqueue(fields, files)
      : Promise.resolve(true);
  }

  const key = fields && !isPaused ? keyOf(fields) : null;
  const hasUnsaved =
    fields !== null && !isPaused && isUnsaved(saved, fields, files);

  const scheduleSave = useEffectEvent(() => {
    if (!hasUnsaved || !save || saved.conflict) return timer.cancel();
    unsavedSince.current ??= Date.now();
    const left = unsavedSince.current + AT_MOST_MS - Date.now();
    timer.schedule(() => void flush(), Math.max(0, Math.min(PAUSE_MS, left)));
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: each change starts the pause again
  useEffect(() => {
    scheduleSave();
  }, [key, files]);

  const show = useEffectEvent(() => {
    isShown.current = true;
    const form = () => flush();
    openForms.add(form);
    // Shown again with what could not be saved when it went away.
    scheduleSave();
    return () => {
      openForms.delete(form);
      isShown.current = false;
    };
  });
  const leave = useEffectEvent(async () => {
    if (fields) onLeave(await flush());
  });
  useEffect(() => {
    const hide = show();
    return () => {
      hide();
      void leave();
    };
  }, []);

  useEventListener(hasUnsaved ? "window" : null, "beforeunload", (event) => {
    event.preventDefault();
    // Whoever stays, or takes a moment to answer, has it saved.
    void flush();
  });

  return {
    status: saved.status,
    conflict: saved.conflict,
    keptFiles: saved.kept,
    hasUnsaved,
    /** Whether a draft of this form is known to be saved. */
    isSaved: saved.revision > 0,
    flush,
    /** A send or a take-over that Core refused over the draft itself. */
    refused(error: MailboxRefusal) {
      void refused(error, async () => false);
    },
    /** Starts over: a new form, or a saved draft opened in it. */
    open(fields: DraftFields, opened?: OpenedMailboxDraft) {
      timer.cancel();
      unsavedSince.current = null;
      isStopped.current = false;
      update(start(fields, opened));
    },
    /** The draft is sent or discarded: what is left on screen is not saved. */
    stop() {
      timer.cancel();
      isStopped.current = true;
    },
    /** The files can only go together: nothing here can read them. */
    removeKeptFiles() {
      update({ kept: [], files: undefined });
      void flush();
    },
    /** After taking the draft back: this form's content goes over it. */
    takeBack(opened: OpenedMailboxDraft) {
      const { files } = latest.current;
      update({
        ...start({ text: "" }, opened),
        key: "",
        kept: files.length > 0 ? [] : opened.files,
        files: files.length > 0 ? undefined : [],
      });
      void flush();
    },
    /**
     * Ends the saves before the draft is sent or discarded. `null` when its
     * state is unknown; revision 0 when it was never saved.
     */
    async settle(files: File[]): Promise<DraftVersion | null> {
      const { fields } = latest.current;
      timer.cancel();
      await queue.current;
      if (current.current.isUnconfirmed && fields) await enqueue(fields, files);
      timer.cancel();
      const { id, revision, kept, files: savedFiles } = current.current;
      if (current.current.isUnconfirmed) return null;
      return {
        id,
        revision,
        ...(kept.length === 0 &&
          !isSameFiles(files, savedFiles) && { replaceFiles: true, files }),
      };
    },
  };
}
