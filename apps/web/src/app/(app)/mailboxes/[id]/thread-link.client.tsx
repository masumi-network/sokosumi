"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

/** Marks the open thread's row: the list stays as it is while threads change. */
export function ThreadLink({
  href,
  ...props
}: ComponentProps<typeof Link> & { href: string }) {
  const isOpen = usePathname() === href;
  return (
    <Link href={href} aria-current={isOpen ? "page" : undefined} {...props} />
  );
}
