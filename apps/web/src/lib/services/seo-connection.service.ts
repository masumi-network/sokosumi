import "server-only";

import type {
  SaveSeoConnectionKeyRequest,
  SeoConnectionStatus,
} from "@sokosumi/core-client";
import {
  changeSeoAuditGithub,
  connectSeoConnection,
  disconnectSeoConnection,
  finalizeSeoConnection,
  getSeoAuditGithub,
  getSeoConnection,
  type SeoGithubChange,
  saveSeoConnectionKey,
} from "@sokosumi/core-client";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { executeCoreOperation } from "@/lib/clients/core.request";
import type {
  SeoGoogleProvider,
  SeoKeyProvider,
} from "@/lib/seo/connection-provider";

export type SeoConnectionProvider = SeoConnectionStatus["provider"];

export const seoConnectionService = {
  async github(auditId: string, change?: SeoGithubChange) {
    const path = { id: auditId };
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        change
          ? changeSeoAuditGithub({ client, path, body: change })
          : getSeoAuditGithub({ client, path, cache: "no-store" }),
      "Could not load GitHub access for the audit",
    );
    return response.data;
  },
  async get(provider: SeoConnectionProvider) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        getSeoConnection({ client, path: { provider }, cache: "no-store" }),
      "Failed to load SEO connection",
    );
    return response.data;
  },
  async connect(provider: SeoGoogleProvider, callbackUrl: string) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        connectSeoConnection({
          client,
          path: { provider },
          body: { callbackUrl },
        }),
      "Failed to connect SEO statistics",
    );
    return response.data;
  },
  async finalize(
    provider: SeoGoogleProvider,
    connectionId?: string,
    sessionUri?: string,
  ) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) =>
        finalizeSeoConnection({
          client,
          path: { provider },
          body: { connectionId, sessionUri },
        }),
      "Failed to finalize SEO connection",
    );
    return response.data;
  },
  async saveKey(provider: SeoKeyProvider, body: SaveSeoConnectionKeyRequest) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) => saveSeoConnectionKey({ client, path: { provider }, body }),
      "Failed to save the SEO connection key",
    );
    return response.data;
  },
  async disconnect(provider: SeoConnectionProvider) {
    const response = await executeCoreOperation(
      createCoreGeneratedClient,
      (client) => disconnectSeoConnection({ client, path: { provider } }),
      "Failed to disconnect SEO statistics",
    );
    return response.data;
  },
};
