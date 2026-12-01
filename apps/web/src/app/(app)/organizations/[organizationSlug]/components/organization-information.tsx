import type { MemberRecord, OrganizationRecord } from "@sokosumi/core-client";
import { MemberRole } from "@sokosumi/core-client";
import { getOrganizationMetadata } from "@sokosumi/utils";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CopyableValue } from "@/components/copyable-value";
import { OrganizationLogo } from "@/components/organizations/organization-logo";
import { Avatar } from "@/components/ui/avatar";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { toDesignMdProfileValue } from "@/lib/helpers/design-md-profile";
import { designMdService } from "@/lib/services/design-md.service";
import { OrganizationDesignMdSection } from "./organization-design-md-section";
import OrganizationEditButton from "./organization-edit-button";
import { OrganizationMetadataProvider } from "./organization-metadata-context";

interface OrganizationInformationProps {
  organization: OrganizationRecord;
  member: Pick<MemberRecord, "role">;
}

/**
 * The workspace's name, logo, slug, website and DESIGN.md, on the Company
 * profile. Deleting the organization stays on the organization page.
 */
export default async function OrganizationInformation({
  organization,
  member,
}: OrganizationInformationProps) {
  const t = await getTranslations("App.Organizations.OrganizationDetail");
  const { role } = member;
  const isOwnerOrAdmin = role === MemberRole.OWNER || role === MemberRole.ADMIN;
  const organizationMetadata = getOrganizationMetadata(organization.metadata);
  const { url: websiteUrl } = organizationMetadata;
  const designMdValue = toDesignMdProfileValue(
    organizationMetadata,
    designMdService.getDesignMdPreviewUrl,
  );
  const detailCards = [
    websiteUrl
      ? {
          label: t("websiteLabel"),
          value: (
            <Link
              href={websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-foreground break-all underline-offset-4 underline"
            >
              {websiteUrl}
            </Link>
          ),
        }
      : null,
  ].filter((card) => card !== null);

  return (
    <OrganizationMetadataProvider organization={organization}>
      <Card className="shadow-none">
        <CardHeader className="gap-6 max-sm:gap-x-0">
          <div className="flex items-center gap-4 sm:gap-5">
            <Avatar className="bg-muted size-16 items-center justify-center rounded-2xl">
              <OrganizationLogo organization={organization} size={28} />
            </Avatar>
            <div className="min-w-0 space-y-2">
              <div className="space-y-1">
                <CardTitle>
                  <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">
                    {organization.name}
                  </h2>
                </CardTitle>
                <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">
                    {t("slugLabel")}
                  </span>
                  <CopyableValue
                    value={organization.slug}
                    copiedFeedback
                    presentation="inline-code"
                    truncateInline={false}
                    codeClassName="bg-muted rounded-md px-2 py-1"
                    buttonClassName="size-7"
                  />
                </div>
              </div>
            </div>
          </div>
          {isOwnerOrAdmin && (
            // On a phone the name leaves no room beside it, so Edit goes on
            // its own row instead of past the screen edge.
            <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:justify-self-start">
              <OrganizationEditButton
                organization={organization}
                className="h-7 gap-1.5 px-2 text-xs"
              />
            </CardAction>
          )}
        </CardHeader>

        {detailCards.length > 0 ? (
          <CardContent>
            <dl className="grid gap-3 sm:grid-cols-2">
              {detailCards.map((card) => (
                <div
                  key={card.label}
                  className="rounded-2xl border border-border bg-popover px-4 py-4"
                >
                  <dt className="text-muted-foreground text-xs font-medium">
                    {card.label}
                  </dt>
                  <dd className="mt-3 text-sm">{card.value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        ) : null}
      </Card>
      <OrganizationDesignMdSection
        owner={{ type: "organization", organizationId: organization.id }}
        canManage={isOwnerOrAdmin}
        editHref={`/organizations/${organization.slug}/design-md/edit`}
        value={designMdValue}
        websiteUrl={websiteUrl}
      />
    </OrganizationMetadataProvider>
  );
}
