import type { NewsletterIssue } from "@sokosumi/core-client";
import { useState } from "react";
import { localDateTimeToIso } from "../../lib/commercials";
import { SubmitButton } from "../submit-button";

interface NewsletterScheduleProps {
  issue: NewsletterIssue;
  timeZone: string;
  recipients: string;
  sender: string;
  busy: boolean;
  onCancel: () => void;
  onSchedule: (when: Date) => Promise<string | null>;
}

export function NewsletterSchedule({
  issue,
  timeZone,
  recipients,
  sender,
  busy,
  onCancel,
  onSchedule,
}: NewsletterScheduleProps) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = `nl-sched-${issue.id}`;
  const [date, time] = value.split("T");
  const instant =
    date && time ? localDateTimeToIso(date, time, timeZone) : null;
  const preview =
    instant &&
    new Date(instant).toLocaleString("en-GB", {
      timeZone,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZoneName: "shortOffset",
    });

  return (
    <form
      className="stack-sm"
      aria-label={`Schedule ${issue.subject}`}
      action={async () => {
        if (busy) return;
        if (!instant) {
          setError(
            "Choose another time. The clocks may skip or repeat this one.",
          );
          document.getElementById(id)?.focus();
          return;
        }
        setError(await onSchedule(new Date(instant)));
      }}
    >
      <div className="nl-row">
        <label className="label" htmlFor={id}>
          Send at ({timeZone})
        </label>
        <input
          id={id}
          name="sendAt"
          type="datetime-local"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          required
          disabled={busy}
          aria-invalid={Boolean(error && !instant)}
          aria-describedby={`${id}-note`}
        />
      </div>
      <p className="note" role="status" id={`${id}-note`}>
        {error ??
          (preview
            ? `Send “${issue.subject}” on ${preview} to ${recipients} from ${sender}.`
            : "Choose the date and time in your project’s time zone.")}
      </p>
      <div className="nl-row">
        <SubmitButton className="button button-primary button-small">
          Confirm schedule
        </SubmitButton>
        <button
          type="button"
          className="button button-ghost button-small"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
