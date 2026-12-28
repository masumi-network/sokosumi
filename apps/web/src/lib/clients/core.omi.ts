import {
  getOmi as coreGetOmi,
  postOmiDailySummary as corePostOmiDailySummary,
  postOmiSync as corePostOmiSync,
} from "@sokosumi/core-client";
import { executeCoreOperation, type GetCoreClient } from "./core.request";

/** Patrick-only Omi Beta voice capture API bindings. */
export function createOmiClient(getClient: GetCoreClient) {
  return {
    getOmi(date?: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          coreGetOmi({
            client,
            query: date ? { date } : undefined,
          }),
        "Failed to load Omi voice snippets",
      );
    },
    syncOmi() {
      return executeCoreOperation(
        getClient,
        (client) => corePostOmiSync({ client }),
        "Failed to sync Omi conversations",
      );
    },
    refreshOmiDailySummary(date: string) {
      return executeCoreOperation(
        getClient,
        (client) =>
          corePostOmiDailySummary({
            client,
            body: { date },
          }),
        "Failed to refresh Omi daily summary",
      );
    },
  };
}
