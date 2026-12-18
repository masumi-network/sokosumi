import type { OrganizationRecord } from "@sokosumi/core-client";
import { getOrganizationMetadata, resolveIpfsOrHttpUrl } from "@sokosumi/utils";
import { Building2 } from "lucide-react";
import Image from "next/image";
import type { ReactNode } from "react";
import { Favicon } from "@/components/ui/favicon";
import { buildFaviconCandidates } from "@/lib/utils/url";

/**
 * An organization record, or a workspace from Core's workspaces list, which
 * carries the website itself.
 */
export type OrganizationLogoSource = Pick<OrganizationRecord, "name" | "logo"> &
  (Pick<OrganizationRecord, "metadata"> | { websiteUrl: string | null });

interface OrganizationLogoProps {
  organization: OrganizationLogoSource;
  size?: number | undefined;
  /** Stands in when there is no logo or favicon. Defaults to a building icon. */
  fallback?: ReactNode;
  /** Tries only the website's own favicon files, no third-party lookups. */
  siteFaviconOnly?: boolean;
}

export function OrganizationLogo({
  organization,
  size = 24,
  fallback = <Building2 size={size} />,
  siteFaviconOnly = false,
}: OrganizationLogoProps) {
  const { name, logo } = organization;
  const url =
    "websiteUrl" in organization
      ? organization.websiteUrl
      : getOrganizationMetadata(organization.metadata).url;

  if (logo) {
    return (
      <Image
        src={resolveIpfsOrHttpUrl(logo)}
        alt={name}
        width={size * 3}
        height={size * 3}
        className="size-full rounded-sm object-cover"
      />
    );
  }

  const faviconSources = url
    ? buildFaviconCandidates(url, { siteOnly: siteFaviconOnly })
    : [];
  if (url && faviconSources.length > 0) {
    return (
      <Favicon
        sources={faviconSources}
        alt={name}
        size={size}
        className="size-full rounded-sm"
        fallback={fallback}
      />
    );
  }

  return fallback;
}
