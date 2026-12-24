"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

/** Marks the open thread's row: the list stays as it is while threads change. */
export function ThreadLink({
  href,
  list,
  ...props
}: ComponentProps<typeof Link> & {
  href: string;
  /** The query of the list it is in, for the way back. */
  list: string;
}) {
  const isOpen = usePathname() === href;
  return (
    <Link
      href={list ? `${href}?${new URLSearchParams({ list })}` : href}
      aria-current={isOpen ? "page" : undefined}
      {...props}
    />
  );
}
