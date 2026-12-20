import type {
  CreateAdminCmoVideoFormatRequest,
  UpdateAdminCmoVideoFormatRequest,
} from "@sokosumi/core-client";
import {
  createAdminCmoVideoFormat as coreCreateAdminCmoVideoFormat,
  deleteAdminCmoVideoFormat as coreDeleteAdminCmoVideoFormat,
  listAdminCmoVideoFormats as coreListAdminCmoVideoFormats,
  retryAdminCmoVideoFormat as coreRetryAdminCmoVideoFormat,
  updateAdminCmoVideoFormat as coreUpdateAdminCmoVideoFormat,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Admin wrappers for the CMO short-video format library. */
export function createCmoVideoFormatsAdminClient(getClient: GetCoreClient) {
  return {
    async listAdminCmoVideoFormats() {
      const response = await executeCoreOperation(
        getClient,
        (client) => coreListAdminCmoVideoFormats({ client, cache: "no-store" }),
        "Failed to fetch video formats",
      );
      return response.data;
    },
    async createAdminCmoVideoFormat(body: CreateAdminCmoVideoFormatRequest) {
      const response = await executeCoreOperation(
        getClient,
        (client) =>
          coreCreateAdminCmoVideoFormat({ client, body, cache: "no-store" }),
        "Failed to add video format",
      );
      return response.data;
    },
    async updateAdminCmoVideoFormat(
      id: string,
      body: UpdateAdminCmoVideoFormatRequest,
    ) {
      const response = await executeCoreOperation(
        getClient,
        (client) =>
          coreUpdateAdminCmoVideoFormat({
            client,
            path: { id },
            body,
            cache: "no-store",
          }),
        "Failed to update video format",
      );
      return response.data;
    },
    async retryAdminCmoVideoFormat(id: string) {
      const response = await executeCoreOperation(
        getClient,
        (client) =>
          coreRetryAdminCmoVideoFormat({
            client,
            path: { id },
            cache: "no-store",
          }),
        "Failed to retry video format",
      );
      return response.data;
    },
    async deleteAdminCmoVideoFormat(id: string) {
      await executeCoreOperation(
        getClient,
        (client) =>
          coreDeleteAdminCmoVideoFormat({
            client,
            path: { id },
            cache: "no-store",
          }),
        "Failed to delete video format",
      );
    },
  };
}
