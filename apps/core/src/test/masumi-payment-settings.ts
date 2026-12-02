import { vi } from "vitest";

// These synthetic credentials are the labels recognized by stubMasumiSyncHttp.
export function setMasumiPaymentFixtures() {
  for (const [prefix, host, keyPrefix] of [
    ["MAINNET", "example.com", "test"],
    ["PREPROD", "preprod.example.com", "test-preprod"],
  ]) {
    for (const service of ["payment", "registry"]) {
      const field = `${prefix}_${service.toUpperCase()}_API`;
      vi.stubEnv(`${field}_URL`, `https://${host}/${service}`);
      vi.stubEnv(`${field}_KEY`, `${keyPrefix}-${service}-key`);
    }
  }
}
