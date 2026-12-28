import Link from "next/link";
import type { ReactNode } from "react";

/**
 * One row of the day, whatever it is: what happened on its first line, who
 * and when under it, and Open at the end, so every row reads and opens the
 * same way. The first line wraps to two on a phone and cuts at one from
 * `sm`; who truncates alone and the time keeps its width, so a long name
 * cannot push the time out of view.
 */
export function HomeRow({
  href,
  icon,
  title,
  meta,
  time,
  open,
}: {
  href: string;
  icon: ReactNode;
  title: string;
  meta: string | null;
  time: ReactNode;
  open: string;
}) {
  return (
    <li>
      <Link
        href={href}
        className="hover:bg-accent focus-visible:ring-ring flex min-w-0 items-center gap-3 rounded-md px-3 py-2 outline-none transition-colors focus-visible:ring-2"
      >
        {icon}
        <span className="min-w-0 flex-1 text-sm">
          <span className="text-foreground line-clamp-2 break-words sm:line-clamp-1">
            {title}
          </span>
          <span className="text-muted-foreground flex min-w-0 items-center gap-1">
            {meta ? <span className="min-w-0 truncate">{meta}</span> : null}
            <span className="flex shrink-0 items-center gap-1">
              {meta ? <span aria-hidden>·</span> : null}
              {time}
            </span>
          </span>
        </span>
        <span className="text-foreground shrink-0 text-sm font-medium">
          {open}
        </span>
      </Link>
    </li>
  );
}
