"use client";

import { resolveIpfsOrHttpUrl } from "@sokosumi/utils";
import { User } from "lucide-react";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface UserProfileAvatarProps {
  name: string;
  image?: string | null;
  size?: "sm" | "md" | "lg";
  showTooltip?: boolean;
  className?: string;
}

export function UserProfileAvatar({
  name,
  image,
  size = "sm",
  showTooltip = false,
  className,
}: UserProfileAvatarProps) {
  const resolvedImage = image ? resolveIpfsOrHttpUrl(image) : null;
  const sizeClass =
    size === "sm" ? "size-5" : size === "md" ? "size-6" : "size-8";
  const userName = name.trim();

  const avatar = (
    <Avatar className={cn(sizeClass, "shrink-0")}>
      {resolvedImage ? (
        <AvatarImage
          src={resolvedImage}
          alt={userName}
          className="object-cover"
          onError={(event) => {
            event.currentTarget.style.display = "none";
          }}
        />
      ) : null}
      <AvatarFallback className="bg-muted text-2xs font-medium">
        {userName.slice(0, 1).toUpperCase() || (
          <User className="size-3" aria-hidden />
        )}
      </AvatarFallback>
    </Avatar>
  );

  if (!showTooltip || !userName) {
    return <span className={cn("inline-flex", className)}>{avatar}</span>;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          role="img"
          aria-label={userName}
          className={cn(
            "focus-visible:ring-ring inline-flex rounded-full outline-hidden focus-visible:ring-2",
            className,
          )}
        >
          {avatar}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {userName}
      </TooltipContent>
    </Tooltip>
  );
}
