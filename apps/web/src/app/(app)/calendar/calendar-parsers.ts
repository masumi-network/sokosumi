import {
  SocialPostStatus,
  type SocialPostStatus as SocialPostStatusValue,
} from "@sokosumi/core-client";
import {
  parseAsArrayOf,
  parseAsBoolean,
  parseAsString,
  parseAsStringEnum,
  parseAsStringLiteral,
} from "nuqs";
import {
  CALENDAR_PRESETS,
  CALENDAR_TYPES,
  CALENDAR_VIEWS,
  FOLDABLE_TYPES,
} from "@/app/calendar/calendar-types";

export const SOCIAL_POST_STATUSES = Object.values(SocialPostStatus).filter(
  (status) => status !== SocialPostStatus.DRAFT,
);

export const calendarParsers = {
  date: parseAsString,
  projectId: parseAsString,
  /** The layers shown; absent means every one the workspace offers. */
  types: parseAsArrayOf(parseAsStringLiteral(CALENDAR_TYPES)),
  /** The people shown; absent means everyone. */
  people: parseAsArrayOf(parseAsString),
  /** Owner or admin reading the Calendar as this member sees it. */
  viewAs: parseAsString,
  postStatus:
    parseAsStringEnum<Exclude<SocialPostStatusValue, "DRAFT">>(
      SOCIAL_POST_STATUSES,
    ),
  timezone: parseAsString,
  view: parseAsStringLiteral(CALENDAR_VIEWS),
  /** Mine, Team or Everything; absent means Mine. */
  preset: parseAsStringLiteral(CALENDAR_PRESETS),
  /** The foldable layers folded; absent means the preset's own. */
  fold: parseAsArrayOf(parseAsStringLiteral(FOLDABLE_TYPES)),
  /** Automation on the calendar; absent means off in Mine, on elsewhere. */
  auto: parseAsBoolean,
  /** Connected calendars (ids) switched off in the sidebar. */
  hideCal: parseAsArrayOf(parseAsString),
  /** A Task to block time for: New event opens with its name and link, once. */
  block: parseAsString,
  blockTitle: parseAsString,
};
