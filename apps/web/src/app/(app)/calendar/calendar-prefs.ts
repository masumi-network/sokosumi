import { isValidTimezone } from "@sokosumi/utils";
import {
  BASE_TYPES,
  CALENDAR_TYPES,
  type CalendarType,
  SOKOSUMI_TYPES,
} from "./calendar-types";

/** What a person chose to see, remembered in a cookie so the server renders it. */
export interface CalendarPrefs {
  /** The Sokosumi layers switched on. */
  layers: CalendarType[];
  /** Teammates added next to the viewer. */
  people: string[];
  /** Connected calendars switched off in the Calendar (ids). */
  hidden: string[];
  /** The viewer unticked their own row. */
  hideMe: boolean;
  /** An IANA zone shown as a second hour column in Week and Day. */
  secondZone?: string | null;
}

export const CALENDAR_PREFS_COOKIE = "sokosumi.calendar";

export const NO_PREFS: CalendarPrefs = {
  layers: [],
  people: [],
  hidden: [],
  hideMe: false,
};

export function parseCalendarPrefs(raw: string | undefined): CalendarPrefs {
  try {
    const value = JSON.parse(
      decodeURIComponent(raw ?? ""),
    ) as Partial<CalendarPrefs>;
    return {
      layers: (value.layers ?? []).filter((layer): layer is CalendarType =>
        (SOKOSUMI_TYPES as readonly string[]).includes(layer),
      ),
      people: (value.people ?? []).filter(
        (person): person is string => typeof person === "string",
      ),
      hidden: (value.hidden ?? []).filter(
        (id): id is string => typeof id === "string",
      ),
      hideMe: value.hideMe === true,
      secondZone:
        typeof value.secondZone === "string" &&
        isValidTimezone(value.secondZone)
          ? value.secondZone
          : null,
    };
  } catch {
    return NO_PREFS;
  }
}

/** Writes the cookie from an event handler; a year, this site only. */
export function saveCalendarPrefs(prefs: CalendarPrefs) {
  document.cookie = `${CALENDAR_PREFS_COOKIE}=${encodeURIComponent(JSON.stringify(prefs))}; path=/; max-age=31536000; samesite=lax`;
}

/** The layers shown: the always-on pair plus the chosen Sokosumi ones, in layer order. */
export function layersShown(chosen: readonly CalendarType[]): CalendarType[] {
  return CALENDAR_TYPES.filter(
    (type) =>
      (BASE_TYPES as readonly string[]).includes(type) || chosen.includes(type),
  );
}

export function isBaseType(type: CalendarType): boolean {
  return (BASE_TYPES as readonly string[]).includes(type);
}
