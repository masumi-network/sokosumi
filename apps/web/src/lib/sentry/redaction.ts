import { withoutMailboxQuery } from "@/lib/analytics/mailbox-search";
import { redactResetPasswordToken } from "./reset-password-token-redaction";

/** The query alone, or Next's router state, which holds the page's query. */
const BARE_QUERY =
  /^(query_string|(url|http)\.query|url\.search|search|(.*\.)?next[-_]router[-_]state[-_]tree)$/i;
/** Not only addresses: the router state names the segment alone. */
const MAILBOX = /mailboxes/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function children(value: unknown): [string, unknown][] {
  return Array.isArray(value) || isRecord(value)
    ? Object.entries(value).filter(([key]) => key !== "sdkProcessingMetadata")
    : [];
}

function concernsMailbox(value: unknown, seen: WeakSet<object>): boolean {
  if (typeof value === "string") return MAILBOX.test(value);
  if (typeof value !== "object" || value === null || seen.has(value))
    return false;
  seen.add(value);
  return children(value).some(([, child]) => concernsMailbox(child, seen));
}

function withoutQueries(
  value: unknown,
  seen: WeakMap<object, unknown>,
): unknown {
  if (typeof value === "string") return withoutMailboxQuery(value);
  if (!Array.isArray(value) && !isRecord(value)) return value;
  if (seen.has(value)) return seen.get(value);
  const clean: unknown[] | Record<string, unknown> = Array.isArray(value)
    ? []
    : { ...value };
  seen.set(value, clean);
  for (const [key, child] of children(value)) {
    if (Array.isArray(clean)) clean.push(withoutQueries(child, seen));
    else if (BARE_QUERY.test(key)) delete clean[key];
    else clean[key] = withoutQueries(child, seen);
  }
  return clean;
}

/** An event or span without what someone searched in a Mailbox (spec T16). */
function redactMailboxSearch<T extends object>(event: T): T {
  return concernsMailbox(event, new WeakSet())
    ? (withoutQueries(event, new WeakMap()) as T)
    : event;
}

/** What no event or span may carry to Sentry. */
export function redactForSentry<T extends object>(event: T): T {
  return redactMailboxSearch(redactResetPasswordToken(event));
}
