/**
 * The page's URL state: which tab, period, page, severity, alert state, sort
 * and impact window. Every link on the page is built here, so a sort keeps the filters
 * and pagination keeps the sort.
 */

export const PERIODS = ["7", "30", "90", "all"] as const;
/** The impact tab's window lengths. Core accepts any whole number of days between its two limits. */
export const IMPACT_WINDOWS = [7, 14, 28, 90] as const;
const DEFAULT_IMPACT_WINDOW = 28;
const DEFAULT_PERIOD = "30";
const MAX_PAGE = 1_000_000;
const SEVERITIES = ["critical", "warning", "info"] as const;
const VIEWS = ["billing", "connections", "impact"] as const;
/**
 * Open hides handled alerts, Handled shows only them. Reopened shows the open
 * alerts staff handled before a newer run or reason. Open is the default.
 */
export const ALERT_STATES = ["open", "reopened", "handled"] as const;
const DEFAULT_ALERT_STATE = "open";

/** Columns each list can sort by. Core sorts the whole list, not the page. */
export const SORTS = {
  alerts: ["severity", "customer", "pages", "at"],
  connections: ["status", "provider", "customer", "at"],
  billing: ["status", "customer", "charged", "cost", "at"],
} as const;

export type Period = (typeof PERIODS)[number];
export type Severity = (typeof SEVERITIES)[number];
export type View = (typeof VIEWS)[number];
export type AlertState = (typeof ALERT_STATES)[number];
export type Order = "asc" | "desc";
type SortableList = keyof typeof SORTS;
export type SortKey = (typeof SORTS)[SortableList][number];

export interface SeoAlertsQuery {
  view?: View;
  period: Period;
  page: number;
  days: number;
  severity?: Severity;
  state: AlertState;
  sort?: SortKey;
  order?: Order;
}

export interface SeoAlertsSearchParams {
  view?: string;
  period?: string;
  page?: string;
  days?: string;
  severity?: string;
  state?: string;
  sort?: string;
  order?: string;
}

const pick = <T extends string>(allowed: readonly T[], value?: string) =>
  allowed.find((item) => item === value);

function sortableList(view?: View): SortableList | undefined {
  if (view === "impact") return undefined;
  return view ?? "alerts";
}

/** Reads the URL. A value outside its allowed list is dropped, never passed to Core. */
export function parseSeoAlertsQuery(
  params: SeoAlertsSearchParams,
): SeoAlertsQuery {
  const view = pick(VIEWS, params.view);
  const requestedPage = Number(params.page);
  const list = sortableList(view);
  const sort = list ? pick<SortKey>(SORTS[list], params.sort) : undefined;
  return {
    view,
    period: pick(PERIODS, params.period) ?? DEFAULT_PERIOD,
    page:
      Number.isSafeInteger(requestedPage) &&
      requestedPage > 0 &&
      requestedPage <= MAX_PAGE
        ? requestedPage
        : 1,
    days:
      IMPACT_WINDOWS.find((value) => String(value) === params.days) ??
      DEFAULT_IMPACT_WINDOW,
    // Only the audit runs list filters by severity.
    severity: view ? undefined : pick(SEVERITIES, params.severity),
    // Only the audit runs list switches state. Other tabs count open alerts.
    state:
      (view ? undefined : pick(ALERT_STATES, params.state)) ??
      DEFAULT_ALERT_STATE,
    sort,
    order: sort ? pick(["asc", "desc"] as const, params.order) : undefined,
  };
}

/** The link to the same page with some state changed. A new tab starts clean. */
export function seoAlertsHref(
  query: SeoAlertsQuery,
  change: Partial<SeoAlertsQuery> = {},
): string {
  const next = { ...query, ...change };
  if ("view" in change && change.view !== query.view) {
    next.severity = undefined;
    next.state = DEFAULT_ALERT_STATE;
    next.sort = undefined;
    next.order = undefined;
  }
  const params = new URLSearchParams({ period: next.period });
  if (next.view) params.set("view", next.view);
  if (next.view === "impact") params.set("days", String(next.days));
  if (next.severity) params.set("severity", next.severity);
  if (next.state !== DEFAULT_ALERT_STATE) params.set("state", next.state);
  if (next.sort) params.set("sort", next.sort);
  if (next.sort && next.order) params.set("order", next.order);
  if (next.page > 1) params.set("page", String(next.page));
  return `/admin/seo-alerts?${params}`;
}

const TEXT_SORTS: readonly SortKey[] = ["customer", "status", "provider"];
/** Core reads a missing order as descending: newest, most severe, largest, Z to A. */
const CORE_DEFAULT_ORDER: Order = "desc";

/** The direction of a first click: text columns A to Z, every other column newest, worst or largest first. */
function firstOrder(key: SortKey): Order {
  return TEXT_SORTS.includes(key) ? "asc" : "desc";
}

/** The order a column shows now, or undefined when the list is not sorted by it. */
export function activeOrder(
  query: SeoAlertsQuery,
  key: SortKey,
): Order | undefined {
  if (query.sort !== key) return undefined;
  return query.order ?? CORE_DEFAULT_ORDER;
}

/** A header link: the first click sorts by the column, the next one flips it. Page goes back to 1. */
export function sortHref(query: SeoAlertsQuery, key: SortKey): string {
  const current = activeOrder(query, key);
  const order: Order = current
    ? current === "asc"
      ? "desc"
      : "asc"
    : firstOrder(key);
  return seoAlertsHref(query, { sort: key, order, page: 1 });
}

/** The arguments `readAdminSeoAlerts` takes for this URL. */
export function alertsRequest(query: SeoAlertsQuery) {
  return {
    period: query.period,
    page: query.page,
    // The impact tab needs the other tabs' counts only, not a page of their rows.
    ...(query.view && {
      view: query.view === "impact" ? ("counts" as const) : query.view,
    }),
    ...(query.severity && { severity: query.severity }),
    state: query.state,
    ...(query.sort && { sort: query.sort }),
    ...(query.order && { order: query.order }),
  };
}
