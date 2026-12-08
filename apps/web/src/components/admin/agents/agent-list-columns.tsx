"use client";

import type { AdminAgentListItem } from "@sokosumi/core-client";
import Link from "next/link";
import type { useFormatter, useTranslations } from "next-intl";
import { createAppColumnHelper } from "@/components/data-table/create-data-table-hook";
import DataTableColumnHeader from "@/components/data-table/data-table-column-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import {
  AgentImage,
  AgentRegistrationLabel,
  AgentStatusBadge,
  AgentTypeBadge,
} from "./agent-registry-badges";

const columnHelper = createAppColumnHelper<AdminAgentListItem>();

export function getAgentListColumns(
  t: ReturnType<typeof useTranslations<"App.Admin.Agents.AgentList">>,
  formatter: ReturnType<typeof useFormatter>,
) {
  return columnHelper.columns([
    columnHelper.accessor("displayName", {
      id: "displayName",
      minSize: 200,
      size: 240,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("agent")} />
      ),
      cell: ({ row }) => {
        const agent = row.original;
        return (
          <div className="flex min-w-0 items-center gap-3">
            <AgentImage src={agent.displayImage} alt="" className="size-8" />
            {/* The table sizes columns to content, so cap the text to let
                long names truncate instead of pushing columns off-screen. */}
            <div className="max-w-72 min-w-0">
              <div className="truncate font-medium" title={agent.displayName}>
                {agent.displayName}
              </div>
              {agent.registryName !== agent.displayName ? (
                <div
                  className="text-muted-foreground truncate text-xs"
                  title={agent.registryName}
                >
                  {t("registryNameHint", { name: agent.registryName })}
                </div>
              ) : null}
            </div>
          </div>
        );
      },
      enableSorting: true,
      enableHiding: false,
    }),

    columnHelper.accessor("type", {
      id: "type",
      minSize: 90,
      size: 90,
      header: () => <span className="text-sm font-medium">{t("type")}</span>,
      cell: ({ row }) => <AgentTypeBadge type={row.original.type} />,
      enableSorting: false,
      enableHiding: false,
    }),

    columnHelper.accessor("paymentType", {
      id: "paymentType",
      minSize: 120,
      size: 120,
      header: () => (
        <span className="text-sm font-medium">{t("registration")}</span>
      ),
      cell: ({ row }) => (
        <AgentRegistrationLabel paymentType={row.original.paymentType} />
      ),
      enableSorting: false,
      enableHiding: false,
    }),

    columnHelper.accessor("hasOverride", {
      id: "hasOverride",
      minSize: 110,
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("override")} />
      ),
      cell: ({ row }) =>
        row.original.hasOverride ? (
          <Badge variant="secondary">{t("hasOverride")}</Badge>
        ) : (
          <span className="text-muted-foreground text-sm">—</span>
        ),
      enableSorting: true,
      enableHiding: false,
    }),

    columnHelper.accessor("status", {
      id: "status",
      minSize: 120,
      size: 120,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("status")} />
      ),
      cell: ({ row }) => <AgentStatusBadge status={row.original.status} />,
      enableSorting: true,
      enableHiding: false,
    }),

    columnHelper.accessor("createdAt", {
      id: "createdAt",
      minSize: 110,
      size: 110,
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t("created")} />
      ),
      cell: ({ row }) => (
        <span
          className="text-muted-foreground whitespace-nowrap"
          title={formatter.dateTime(row.original.createdAt, "dateTimeMedium")}
        >
          {formatter.dateTime(row.original.createdAt, { dateStyle: "medium" })}
        </span>
      ),
      enableSorting: true,
      enableHiding: false,
    }),

    columnHelper.display({
      id: "actions",
      minSize: 88,
      size: 88,
      maxSize: 88,
      header: () => (
        <div className="p-2 text-right text-sm font-medium">{t("actions")}</div>
      ),
      cell: ({ row }) => (
        <div className="text-right">
          <Button variant="outline" size="sm" asChild>
            <Link href={`/admin/agents/${row.original.id}`}>{t("manage")}</Link>
          </Button>
        </div>
      ),
      enableSorting: false,
      enableHiding: false,
    }),
  ]);
}
