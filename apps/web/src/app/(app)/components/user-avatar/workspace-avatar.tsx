"use client";

import type { SessionUser } from "@sokosumi/utils";
import gravatarUrl from "gravatar-url";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import UserAvatarContent from "@/app/components/user-avatar/user-avatar-content";
import {
  OrganizationLogo,
  type OrganizationLogoSource,
} from "@/components/organizations/organization-logo";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import { getInitials } from "@/lib/utils/text";

interface WorkspaceAvatarProps {
  sessionUser: SessionUser;
  organization?: OrganizationLogoSource | null;
  className?: string;
  logoSize?: number;
  /** Stands in for an organization with no logo or favicon; defaults to its initial. */
  logoFallback?: ReactNode;
  /**
   * When true, the avatar is purely visual (e.g. closed switcher trigger that
   * already exposes the workspace name in text). Hides the image from AT.
   */
  decorative?: boolean;
}

/**
 * A workspace's face: the organization's logo, or the user's own avatar for
 * the personal workspace. The Workspace switcher and the task workspace
 * dialog both draw it.
 */
export function WorkspaceAvatar({
  sessionUser,
  organization,
  className = "size-8",
  logoSize = 18,
  logoFallback,
  decorative = false,
}: WorkspaceAvatarProps) {
  const t = useTranslations("Components.OrganizationSwitcher");
  const avatar = organization ? (
    <Avatar className={cn("bg-muted items-center justify-center", className)}>
      <OrganizationLogo
        organization={organization}
        size={logoSize}
        // The site's own favicon or the initial, as the Organization wizard
        // showed: a third-party lookup draws a stock globe for a missing icon.
        siteFaviconOnly
        fallback={
          logoFallback ?? (
            <span
              aria-hidden="true"
              className="text-muted-foreground leading-none font-medium"
              style={{ fontSize: Math.round(logoSize * 0.8) }}
            >
              {getInitials(organization.name).slice(0, 1)}
            </span>
          )
        }
      />
    </Avatar>
  ) : (
    <UserAvatarContent
      className={className}
      imageUrl={
        sessionUser.image ??
        gravatarUrl(sessionUser.email, {
          size: 80,
          default: "404",
        })
      }
      imageAlt={decorative ? "" : (sessionUser.name ?? t("userAvatarAlt"))}
    />
  );

  if (decorative) {
    return <span aria-hidden="true">{avatar}</span>;
  }

  return avatar;
}
