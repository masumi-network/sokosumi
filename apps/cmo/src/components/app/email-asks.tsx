"use client";

import { type ReactNode, useId, useState, useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";

/** Saves the member's choice; a refusal comes back as text. */
export type SaveEmailChoice = (enabled: boolean) => Promise<string | null>;

/** One email choice in Settings: a title, a note and On / Off. */
function EmailSwitch({
  title,
  note,
  enabled,
  save: saveChoice,
}: {
  title: string;
  note: ReactNode;
  enabled: boolean;
  save: SaveEmailChoice;
}) {
  const id = useId();
  const [on, setOn] = useState(enabled);
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = (next: boolean) => {
    if (next === on) return;
    setOn(next);
    startSaving(async () => {
      // A refusal comes back as text; a lost session or network throws.
      const refused = await saveChoice(next).catch(
        () => "That did not save. Try again.",
      );
      setError(refused);
      if (refused) setOn(!next);
    });
  };

  return (
    <div className="li setting-row">
      <span className="grow">
        <b id={id}>{title}</b>
        <br />
        <span className="note">{note}</span>
      </span>
      <span className="setting-toggle" role="group" aria-labelledby={id}>
        <button
          type="button"
          className="chip"
          aria-pressed={on}
          disabled={saving}
          onClick={() => save(true)}
        >
          On
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={!on}
          disabled={saving}
          onClick={() => save(false)}
        >
          Off
        </button>
      </span>
      {error ? (
        <p className="note" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface EmailAsksSettingProps {
  enabled: boolean;
  /** The member's own address, where the emails go. */
  email: string;
  setEmailAsks: SaveEmailChoice;
}

/**
 * Whether Cuso also emails this member when something waits for them (a
 * strategy to approve, posts waiting for an OK). Off until they turn it on;
 * a reply to such an email goes to Cuso like any email to him.
 */
export function EmailAsksSetting({
  enabled,
  email,
  setEmailAsks,
}: EmailAsksSettingProps) {
  return (
    <EmailSwitch
      title={`Email me when ${AGENT_NAME} needs me`}
      note={`When something waits for you, like a strategy or posts to approve, ${AGENT_NAME} also emails ${email}. Reply to answer him. At most 3 emails a day.`}
      enabled={enabled}
      save={setEmailAsks}
    />
  );
}

interface RecoveryEmailsSettingProps {
  enabled: boolean;
  /** The member's own address, where the emails go. */
  email: string;
  setRecoveryEmails: SaveEmailChoice;
}

/**
 * Whether Cuso reminds the person who hired him about a step of hiring that
 * waits (docs/features/cmo-recovery-emails.md). On by default; it holds for
 * every Cuso they hired, and the emails' own link turns it off too.
 */
export function RecoveryEmailsSetting({
  enabled,
  email,
  setRecoveryEmails,
}: RecoveryEmailsSettingProps) {
  return (
    <EmailSwitch
      title="Reminders about unfinished steps"
      note={`For every business where you hired ${AGENT_NAME}: when a step waits, like a plan to choose or an account to connect, he emails ${email} about it. At most one a day.`}
      enabled={enabled}
      save={setRecoveryEmails}
    />
  );
}
