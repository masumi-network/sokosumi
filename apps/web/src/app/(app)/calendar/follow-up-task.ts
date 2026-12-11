import type { MeetingCalendarItem } from "@sokosumi/core-client";

/** The translated words a follow-up Task is written with. */
export interface FollowUpCopy {
  untitled: string;
  name: (title: string) => string;
  from: (title: string, when: string) => string;
  guests: string;
  notes: string;
  event: string;
}

/**
 * The name and brief of a Task that follows up one of your own meetings:
 * what it was and when, who came, its notes and its link. It prefills the
 * ordinary New task form; the action itself is still the user's to write.
 */
export function followUpTask(
  meeting: MeetingCalendarItem,
  when: string,
  copy: FollowUpCopy,
): { name: string; prompt: string } {
  const title = meeting.title?.trim() || copy.untitled;
  const notes = meeting.description?.trim();
  const parts = [
    copy.from(title, when),
    meeting.guests.length
      ? `${copy.guests}: ${meeting.guests.join(", ")}`
      : null,
    notes ? `${copy.notes}:\n${notes}` : null,
    meeting.link ? `${copy.event}: ${meeting.link}` : null,
  ];
  return {
    name: copy.name(title),
    prompt: parts.filter(Boolean).join("\n\n"),
  };
}
