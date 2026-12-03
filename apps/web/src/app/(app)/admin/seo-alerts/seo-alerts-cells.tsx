import Link from "next/link";
import type { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

export type Translate = Awaited<
  ReturnType<typeof getTranslations<"App.Admin.SeoAlerts">>
>;
export type Format = Awaited<ReturnType<typeof getFormatter>>;

/** Shown in a figure cell that has no value. */
export const NO_VALUE = "—";
const SHORT_ID_LENGTH = 8;

export function workspaceHref(row: {
  workspaceOrganizationSlug?: string | null;
  workspaceUserId?: string | null;
}) {
  if (row.workspaceOrganizationSlug)
    return `/admin/organizations/${encodeURIComponent(row.workspaceOrganizationSlug)}`;
  if (row.workspaceUserId)
    return `/admin/users/${encodeURIComponent(row.workspaceUserId)}`;
  return undefined;
}

/** The workspace name, linked to its admin page, with the website under it. */
export function CustomerCell({
  row,
}: {
  row: {
    workspaceId?: string | null;
    workspaceName?: string | null;
    workspaceOrganizationSlug?: string | null;
    workspaceUserId?: string | null;
    siteUrl?: string | null;
  };
}) {
  const name =
    row.workspaceName ?? row.workspaceId?.slice(0, SHORT_ID_LENGTH) ?? NO_VALUE;
  const href = workspaceHref(row);
  return (
    <div className="min-w-0">
      {href ? (
        <Link href={href} className="font-medium hover:underline">
          {name}
        </Link>
      ) : (
        <span className="font-medium">{name}</span>
      )}
      {row.siteUrl && (
        <div className="text-muted-foreground max-w-64 truncate text-xs">
          {row.siteUrl}
        </div>
      )}
    </div>
  );
}

/** A date with its age under it ("9 days ago"). */
export function WhenCell({
  at,
  now,
  format,
}: {
  at: Date;
  now: Date;
  format: Format;
}) {
  return (
    <div>
      <time dateTime={at.toISOString()} className="tabular-nums">
        {format.dateTime(at, { dateStyle: "medium" })}
      </time>
      <div className="text-muted-foreground text-xs">
        {format.relativeTime(at, now)}
      </div>
    </div>
  );
}

/** A label and a selectable value, for IDs staff paste elsewhere. */
export function Reference({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string;
}) {
  const code = <code className="select-all break-all">{value}</code>;
  return (
    <span className="text-muted-foreground text-xs">
      {label}{" "}
      {href ? (
        <Link href={href} className="underline">
          {code}
        </Link>
      ) : (
        code
      )}
    </span>
  );
}

/** One label and value pair in a detail panel. */
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}
