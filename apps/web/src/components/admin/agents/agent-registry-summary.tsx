"use client";

import type { AdminAgentRegistry } from "@sokosumi/core-client";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { ExpandableMarkdown } from "@/components/expandable-markdown";
import { cn } from "@/lib/utils";

import {
  AgentImage,
  AgentRegistrationLabel,
  AgentStatusBadge,
  AgentTypeBadge,
} from "./agent-registry-badges";

function SummaryField({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

function SummaryImage({
  label,
  src,
  emptyLabel,
  round,
}: {
  label: string;
  src: string | null;
  emptyLabel: string;
  round?: boolean;
}) {
  return (
    <figure className="flex min-w-0 items-center gap-3">
      <AgentImage
        src={src}
        alt={label}
        className={cn("size-12", round && "rounded-full")}
      />
      <figcaption className="min-w-0 space-y-0.5">
        <p className="text-muted-foreground text-xs font-medium">{label}</p>
        {src ? (
          <p className="truncate text-sm" title={src}>
            {src}
          </p>
        ) : (
          <p className="text-muted-foreground text-sm">{emptyLabel}</p>
        )}
      </figcaption>
    </figure>
  );
}

/** What the registry says about the agent, before any Sokosumi override. */
export function AgentRegistrySummary({
  registry,
}: {
  registry: AdminAgentRegistry;
}) {
  const t = useTranslations("App.Admin.Agents.AgentDetail");
  const tExpand = useTranslations("App.Tasks.Detail");
  const formatter = useFormatter();
  const discoveryUrl = registry.openApiSpecUrl ?? registry.x402ResourcesUrl;
  const empty = t("emptyValue");

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("registryTitle")}</h2>
      <div className="space-y-5 rounded-lg border p-4">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-4">
          <SummaryField label={t("summary.type")}>
            <AgentTypeBadge type={registry.type} />
          </SummaryField>
          <SummaryField label={t("summary.registration")}>
            <AgentRegistrationLabel paymentType={registry.paymentType} />
          </SummaryField>
          <SummaryField label={t("summary.status")}>
            <AgentStatusBadge status={registry.status} />
          </SummaryField>
          <SummaryField label={t("summary.metadataVersion")}>
            {registry.metadataVersion}
          </SummaryField>

          <SummaryField label={t("registryName")} className="col-span-2">
            <span className="break-words">{registry.name}</span>
          </SummaryField>
          <SummaryField
            label={t("blockchainIdentifier")}
            className="col-span-2"
          >
            <span className="font-mono text-xs break-all">
              {registry.blockchainIdentifier}
            </span>
          </SummaryField>

          <SummaryField label={t("fields.apiBaseUrl")} className="col-span-2">
            <span className="break-all">{registry.apiBaseUrl ?? empty}</span>
          </SummaryField>
          {discoveryUrl ? (
            <SummaryField
              label={
                registry.openApiSpecUrl
                  ? t("summary.openApiSpecUrl")
                  : t("summary.x402ResourcesUrl")
              }
              className="col-span-2"
            >
              <span className="break-all">{discoveryUrl}</span>
            </SummaryField>
          ) : null}

          <SummaryField label={t("summary.createdAt")}>
            {formatter.dateTime(registry.createdAt, "dateTimeMedium")}
          </SummaryField>
          <SummaryField label={t("summary.updatedAt")}>
            {formatter.dateTime(registry.updatedAt, "dateTimeMedium")}
          </SummaryField>
        </dl>

        <div className="grid gap-4 border-t pt-4 sm:grid-cols-3">
          <SummaryImage
            label={t("summary.image")}
            src={registry.image}
            emptyLabel={t("summary.noImage")}
          />
          <SummaryImage
            label={t("summary.authorImage")}
            src={registry.authorImage}
            emptyLabel={t("summary.noImage")}
            round
          />
          <SummaryImage
            label={t("summary.icon")}
            src={registry.icon}
            emptyLabel={t("summary.noImage")}
          />
        </div>

        <div className="space-y-1 border-t pt-4">
          <p className="text-muted-foreground text-xs font-medium">
            {t("registryDescription")}
          </p>
          {registry.description ? (
            <ExpandableMarkdown
              content={registry.description}
              className="text-foreground text-sm"
              expandLabel={tExpand("expand")}
              collapseLabel={tExpand("collapse")}
              fadeClassName="to-background"
            />
          ) : (
            <p className="text-sm">{empty}</p>
          )}
        </div>
      </div>
    </section>
  );
}
