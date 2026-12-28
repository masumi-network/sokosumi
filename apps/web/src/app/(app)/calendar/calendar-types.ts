import type { WorkspaceCalendarEntry } from "@sokosumi/core-client";

/** The five densities of the one calendar. */
export const CALENDAR_VIEWS = [
  "day",
  "week",
  "month",
  "team",
  "agenda",
] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/**
 * Who and how much: Mine is the viewer's own time with loops folded, Team is
 * everyone in the Team view, Everything is everyone with every layer spread
 * but posts (ADR 0089).
 */
export const CALENDAR_PRESETS = ["mine", "team", "all"] as const;

/** The layers automation comes from; each folds into one pill per day unless spread. */
export const FOLDABLE_TYPES = ["tasks", "sokoBot", "social"] as const;
export type FoldableType = (typeof FOLDABLE_TYPES)[number];

export function isFoldable(type: CalendarType): type is FoldableType {
  return (FOLDABLE_TYPES as readonly CalendarType[]).includes(type);
}

/** Automation folds everywhere unless the URL spreads a layer. */
export const DEFAULT_FOLD: readonly FoldableType[] = FOLDABLE_TYPES;

/** The layers the Calendar shows. Each one is a switch in the rail. */
export const CALENDAR_TYPES = [
  "tasks",
  "sokoBot",
  "social",
  "newsletter",
  "marketing",
  "contacts",
  "leave",
  "meetings",
] as const;
export type CalendarType = (typeof CALENDAR_TYPES)[number];

const TYPE_OF_KIND = {
  RUN: "tasks",
  RUN_AT: "tasks",
  socialPost: "social",
  newsletterIssue: "newsletter",
  contactFollowUp: "contacts",
  marketingPiece: "marketing",
  sokoBotRun: "sokoBot",
  companyLeave: "leave",
  meeting: "meetings",
} as const satisfies Record<WorkspaceCalendarEntry["kind"], CalendarType>;

export function calendarTypeOf(item: WorkspaceCalendarEntry): CalendarType {
  return TYPE_OF_KIND[item.kind];
}

/**
 * The layers a workspace offers right now. Matches Core's silent drops:
 * Newsletter only where it has it; Follow-ups, days away and meetings never
 * under a Project.
 */
export function availableCalendarTypes(
  newsletterEnabled: boolean,
  options: { projectId?: string | null } = {},
): CalendarType[] {
  return CALENDAR_TYPES.filter((type) => {
    if (type === "newsletter" && !newsletterEnabled) return false;
    if (
      (type === "contacts" || type === "leave" || type === "meetings") &&
      options.projectId
    )
      return false;
    return true;
  });
}

/** The `types` value Core takes for the selected layers. */
export function calendarTypesQuery(selected: readonly CalendarType[]): string {
  return selected.join(",");
}

/** What Me always shows: the viewer's connected calendars and days away. */
export const BASE_TYPES = [
  "meetings",
  "leave",
] as const satisfies readonly CalendarType[];

/** Everything else is Sokosumi's own and opt-in, switched on one by one. */
export const SOKOSUMI_TYPES = [
  "contacts",
  "marketing",
  "newsletter",
  "tasks",
  "sokoBot",
  "social",
] as const satisfies readonly CalendarType[];
