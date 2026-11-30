import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { hasAppInFront } from "@/lib/ably/channel-occupancy";
import {
  publishCalendarAccessRevoked,
  publishChatRoomsChanged,
} from "@/lib/ably/publish";
import { recordCoreError } from "@/lib/evlog";
import { publishedLocally } from "./local-ably";
import { installEvalOutboundGuard, outboundAttempts } from "./outbound-guard";

vi.mock("ably", () => import("./local-ably"));
vi.mock("@/lib/evlog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evlog")>()),
  recordCoreError: vi.fn(),
}));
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

it("takes Core's batch publish of a chat-rooms change without an error", async () => {
  const before = publishedLocally.length;
  await publishChatRoomsChanged({
    userIds: ["user-1", "user-2"],
    collections: ["active"],
    roomId: "room-1",
  });
  expect(publishedLocally.length - before).toBe(2);
  expect(recordCoreError).not.toHaveBeenCalled();
  expect(outboundAttempts()).toEqual([]);
});

it("runs Core's realtime publish and presence read without reaching Ably", async () => {
  const before = publishedLocally.length;
  await publishCalendarAccessRevoked({
    userId: "user-1",
    workspaceId: "workspace-1",
    organizationId: "organization-1",
  });
  expect(publishedLocally.length - before).toBe(1);
  expect(await hasAppInFront("user-1")).toBe(false);
  expect(transport).not.toHaveBeenCalled();
  expect(outboundAttempts()).toEqual([]);
});
