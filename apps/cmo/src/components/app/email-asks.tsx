"use client";

import { useId, useState, useTransition } from "react";
import { AGENT_NAME } from "../../lib/agent";

/** Saves the member's choice; a refusal comes back as text. */
export type SetEmailAsks = (enabled: boolean) => Promise<string | null>;

interface EmailAsksSettingProps {
  enabled: boolean;
  /** The member's own address, where the emails go. */
  email: string;
  setEmailAsks: SetEmailAsks;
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
  const id = useId();
  const [on, setOn] = useState(enabled);
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const save = (next: boolean) => {
    if (next === on) return;
    setOn(next);
    startSaving(async () => {
      const refused = await setEmailAsks(next);
      setError(refused);
      if (refused) setOn(!next);
    });
  };

  return (
    <div className="li setting-row">
      <span className="grow">
        <b id={id}>Email me when {AGENT_NAME} needs me</b>
        <br />
        <span className="note">
          When something waits for you, like a strategy or posts to approve,{" "}
          {AGENT_NAME} also emails {email}. Reply to answer him. At most 3
          emails a day.
        </span>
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
