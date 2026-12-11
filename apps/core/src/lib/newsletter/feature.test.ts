import { beforeEach, describe, expect, it, vi } from "vitest";
import { CUSO_BOT_WHERE, LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";

import {
  isNewsletterWorkspaceEnabled,
  NEWSLETTER_BETA_SCOPE,
  NEWSLETTER_WEBHOOK_SCOPE,
} from "./feature";

const workspace = vi.hoisted(() => ({ findUnique: vi.fn() }));

vi.mock("@/lib/db/prisma", () => ({ default: { workspace } }));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("newsletter workspace beta gate", () => {
  it.each([null, { slug: "other" }, { slug: "utxo" }])(
    "requires the project's workspace organization to be utxo: %s",
    async (organization) => {
      workspace.findUnique.mockResolvedValue({ organization });
      expect(await isNewsletterWorkspaceEnabled("workspace_1")).toBe(
        organization?.slug === "utxo",
      );
      expect(workspace.findUnique).toHaveBeenCalledWith({
        where: { id: "workspace_1" },
        select: { organization: { select: { slug: true } } },
      });
    },
  );

  it("rejects missing and unknown workspaces", async () => {
    expect(await isNewsletterWorkspaceEnabled(null)).toBe(false);
    expect(workspace.findUnique).not.toHaveBeenCalled();
    workspace.findUnique.mockResolvedValue(null);
    expect(await isNewsletterWorkspaceEnabled("unknown")).toBe(false);
  });

  it("propagates workspace lookup failures", async () => {
    workspace.findUnique.mockRejectedValue(new Error("Database unavailable"));
    await expect(isNewsletterWorkspaceEnabled("workspace_1")).rejects.toThrow(
      "Database unavailable",
    );
  });

  it("keeps NEWSLETTER_BETA_SCOPE and NEWSLETTER_WEBHOOK_SCOPE under a single project key with live vs historical CMO scopes", () => {
    expect(Object.keys(NEWSLETTER_BETA_SCOPE)).toEqual(["project"]);
    expect(NEWSLETTER_BETA_SCOPE).toEqual({
      project: {
        OR: [
          { workspace: { organization: { slug: "utxo" } } },
          {
            sokoBots: { some: LIVE_CUSO_WHERE },
            testCopyOfProjectId: null,
          },
        ],
      },
    });
    expect(Object.keys(NEWSLETTER_WEBHOOK_SCOPE)).toEqual(["project"]);
    expect(NEWSLETTER_WEBHOOK_SCOPE).toEqual({
      project: {
        OR: [
          { workspace: { organization: { slug: "utxo" } } },
          {
            sokoBots: { some: CUSO_BOT_WHERE },
            testCopyOfProjectId: null,
          },
        ],
      },
    });
  });
});
