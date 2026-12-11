import "server-only";

import type {
  OmiDailySummary,
  OmiOverview,
  OmiSyncResult,
} from "@sokosumi/core-client";
import { coreClient, coreClientNoRedirect } from "@/lib/clients/core.client";

export const omiService = {
  async getOverview(date?: string): Promise<OmiOverview> {
    const response = await coreClient.getOmi(date);
    return response.data;
  },

  async sync(): Promise<OmiSyncResult> {
    const response = await coreClientNoRedirect.syncOmi();
    return response.data;
  },

  async refreshDailySummary(date: string): Promise<OmiDailySummary | null> {
    const response = await coreClientNoRedirect.refreshOmiDailySummary(date);
    return response.data;
  },
};
