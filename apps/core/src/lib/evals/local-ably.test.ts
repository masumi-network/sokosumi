import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { hasAppInFront } from "@/lib/ably/channel-occupancy";
import { publishCalendarAccessRevoked } from "@/lib/ably/publish";
import { publishedLocally } from "./local-ably";
import { installEvalOutboundGuard, outboundAttempts } from "./outbound-guard";

vi.mock("ably", () => import("./local-ably"));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    ABLY_PUBLISH_ONLY_KEY: "local:key",
    ABLY_SUBSCRIBE_ONLY_KEY: "local:key",
    NETWORK: "mainnet",
  }),
}));

const transport = vi.fn(async () => {
  throw new Error("network is disabled in this test");
});
beforeAll(() => {
  vi.stubGlobal("fetch", transport);
  installEvalOutboundGuard("enforce");
});
afterAll(() => vi.unstubAllGlobals());

it("runs Core's realtime publish and presence read without reaching Ably", async () => {
  await publishCalendarAccessRevoked({
    userId: "user-1",
    workspaceId: "workspace-1",
    organizationId: "organization-1",
  });
  expect(publishedLocally).toHaveLength(1);
  expect(await hasAppInFront("user-1")).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  expect(outboundAttempts()).toEqual([]);
});
