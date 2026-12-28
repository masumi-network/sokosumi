"use client";

import { ChevronDown, Folder } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** The folders beside the tabs. The button names the one that is shown. */
export function MailboxFolders({
  label,
  folders,
}: {
  label: string;
  folders: { label: string; href: string; isShown: boolean }[];
}) {
  const shown = folders.find((folder) => folder.isShown);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={shown ? "secondary" : "ghost"}
          className="h-10 shrink-0 px-2 focus-visible:ring-inset focus-visible:ring-offset-0 md:h-9"
          aria-label={shown ? `${label}: ${shown.label}` : label}
        >
          {/* Not both: the tabs need the room in the narrow list column. */}
          {shown?.label ?? <Folder aria-hidden />}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {folders.map((folder) => (
          <DropdownMenuItem key={folder.href} asChild>
            <Link
              href={folder.href}
              aria-current={folder.isShown ? "page" : undefined}
              className="aria-[current=page]:font-medium"
            >
              {folder.label}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
