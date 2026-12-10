import type { SokosumiNetwork } from "@sokosumi/core-client";
import { describe, expect, it } from "vitest";
import { MAINNET, PREPROD } from "./network-choice";
import {
  isMainnetOnlyPath,
  resolveNetworkSwitchTarget,
  stripNetworkQuery,
} from "./network-switch-target";

const ORIGIN = "https://app.sokosumi.test";

describe("resolveNetworkSwitchTarget", () => {
  it.each<[string, SokosumiNetwork, string]>([
    ["/agents/agent-1", PREPROD, "/agents"],
    ["/agents/agent-1", MAINNET, "/agents"],
    ["/agents/agent-1/jobs", PREPROD, "/agents"],
    ["/agents/agent-1/jobs/job-9?tab=output", MAINNET, "/agents"],
    ["/agents/agent-1/jobs/job-9", PREPROD, "/agents"],
  ])(
    "routes agent and job detail %s (%s) to %s",
    (returnTo, network, expected) => {
      expect(resolveNetworkSwitchTarget(returnTo, network, ORIGIN)).toBe(
        expected,
      );
    },
  );

  it("keeps the agents catalog route with query params", () => {
    expect(
      resolveNetworkSwitchTarget("/agents?category=dev", PREPROD, ORIGIN),
    ).toBe("/agents?category=dev");
  });

  it.each([
    "/agents/soko-bots",
    "/agents/soko-bots?q=helper",
    "/agents/soko-bots/bot-1",
    "/agents/coworkers",
    "/agents/coworkers/cw-1",
  ])("preserves /agents list subpath %s across switches", (returnTo) => {
    expect(resolveNetworkSwitchTarget(returnTo, PREPROD, ORIGIN)).toBe(
      returnTo,
    );
    expect(resolveNetworkSwitchTarget(returnTo, MAINNET, ORIGIN)).toBe(
      returnTo,
    );
  });

  it("preserves Mainnet agent and job detail paths with query when preserveDetail is set (stale reset)", () => {
    expect(
      resolveNetworkSwitchTarget(
        "/agents/agent-1/jobs/job-9?tab=output",
        MAINNET,
        ORIGIN,
        true,
      ),
    ).toBe("/agents/agent-1/jobs/job-9?tab=output");
    expect(
      resolveNetworkSwitchTarget("/agents/agent-1?q=1", MAINNET, ORIGIN, true),
    ).toBe("/agents/agent-1?q=1");
  });

  it("routes /billing to /history when switching to Preprod and keeps it on Mainnet", () => {
    expect(resolveNetworkSwitchTarget("/billing", PREPROD, ORIGIN)).toBe(
      "/history",
    );
    expect(
      resolveNetworkSwitchTarget("/billing/invoices?page=2", PREPROD, ORIGIN),
    ).toBe("/history");
    expect(resolveNetworkSwitchTarget("/billing", MAINNET, ORIGIN)).toBe(
      "/billing",
    );
  });

  it.each([
    "/history?scope=org&q=invoice",
    "/tasks?view=board",
    "/chat",
    "/drive",
    "/account#profile",
  ])("preserves shared route %s across switches", (returnTo) => {
    expect(resolveNetworkSwitchTarget(returnTo, PREPROD, ORIGIN)).toBe(
      returnTo,
    );
    expect(resolveNetworkSwitchTarget(returnTo, MAINNET, ORIGIN)).toBe(
      returnTo,
    );
  });

  it.each([
    undefined,
    "",
    "https://elsewhere.example/x",
    "//elsewhere.example",
  ])("falls back to / for unsafe or empty returnTo %j", (returnTo) => {
    expect(resolveNetworkSwitchTarget(returnTo, MAINNET, ORIGIN)).toBe("/");
  });

  it("drops the network query param across prompt confirm, switcher, and strip targets", () => {
    expect(
      resolveNetworkSwitchTarget(
        "/agents/agent-1/jobs/job-9?tab=output&network=preprod",
        PREPROD,
        ORIGIN,
        true,
      ),
    ).toBe("/agents/agent-1/jobs/job-9?tab=output");
    expect(
      resolveNetworkSwitchTarget(
        "/history?scope=org&network=preprod#top",
        MAINNET,
        ORIGIN,
      ),
    ).toBe("/history?scope=org#top");
    expect(
      resolveNetworkSwitchTarget(
        "/agents/agent-1?network=preprod",
        MAINNET,
        ORIGIN,
      ),
    ).toBe("/agents");
    expect(stripNetworkQuery("/tasks?view=board", ORIGIN)).toBe(
      "/tasks?view=board",
    );
  });

  it("identifies Mainnet-only paths and leaves Network-aware paths false", () => {
    for (const path of [
      "/billing",
      "/billing/invoices",
      "/seo",
      "/studio",
      "/competitors",
    ]) {
      expect(isMainnetOnlyPath(path)).toBe(true);
    }
    for (const path of [
      "/agents",
      "/agents/a1",
      "/history",
      "/tasks",
      "/billing-help",
    ]) {
      expect(isMainnetOnlyPath(path)).toBe(false);
    }
  });
});
