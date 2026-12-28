"use client";

import { useState } from "react";
import { SubmitButton } from "../submit-button";

/**
 * The owner's own words for a change, before they say yes. Core only takes
 * them over the wording shown here, so a rewrite that landed meanwhile is
 * read first.
 */
export function Wording({
  text,
  title,
  save,
}: {
  text: string;
  /** What the change is, for the field's name. */
  title: string;
  save: (text: string) => Promise<string | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <details>
      <summary className="note">Change the wording</summary>
      <form
        className="stack-sm"
        action={async (form) => {
          const next = String(form.get("newText") ?? "").trim();
          setError(next === text ? null : await save(next));
        }}
      >
        <textarea
          name="newText"
          aria-label={`New text for "${title}"`}
          defaultValue={text}
          rows={3}
          minLength={10}
          maxLength={2000}
          required
        />
        {error ? (
          <p className="note" role="alert">
            {error}
          </p>
        ) : null}
        <div>
          <SubmitButton className="button button-secondary button-small">
            Save wording
          </SubmitButton>
        </div>
      </form>
    </details>
  );
}
