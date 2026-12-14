import { SEO_FULL_AUDIT_CREDITS } from "@sokosumi/utils";
import { describe, expect, it, vi } from "vitest";

const seed = "https://shop.example/products/kettle";
const state = vi.hoisted(() => ({
  inTransaction: false,
  queued: [] as boolean[],
}));
const tx = vi.hoisted(() => ({
  projectSeoObservation: {
    count: vi.fn(async () => 0),
    create: vi.fn(async () => ({ id: "evidence" })),
  },
  projectSeoAnalysis: { update: vi.fn(async () => ({})) },
}));

vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (client: typeof tx) => unknown) => {
    state.inTransaction = true;
    try {
      return await run(tx);
    } finally {
      state.inTransaction = false;
    }
  },
}));
vi.mock("./seo-derived-site-evidence", () => {
  const record = async () => {
    state.queued.push(state.inTransaction);
  };
  return {
    queueSiteEvidenceDerivation: record,
    queueSavedSiteEvidenceDerivation: record,
  };
});
vi.mock("./seo-task-audit-context", () => ({
  requireSeoTaskAuditContext: async () => ({
    actor: {
      userId: "owner",
      organizationId: "organization",
      workspaceId: "workspace",
      owner: { kind: "project", id: "project" },
    },
    analysis: {
      id: "analysis",
      request: {},
      pageIds: ["page"],
      scopeVersion: 1,
    },
    task: { status: "RUNNING" },
    pageUrls: [seed],
  }),
}));
vi.mock("@/lib/seo/related-page-selection", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  originalSeoAuditPacket: () => ({
    inspectRelated: true,
    price: { kind: "fixed", credits: SEO_FULL_AUDIT_CREDITS },
    pageUrls: [seed],
  }),
  publicSeoRedirectOrigin: () => undefined,
  selectSeoRelatedPages: () => [seed],
  validateSeoSiteEvidence: () => {},
}));

import { freezeSeoTaskRelatedIndexing } from "./seo-task-pages.service";

describe("freezeSeoTaskRelatedIndexing", () => {
  it("queues seo-bot's site evidence after the freeze commits, not inside it", async () => {
    await freezeSeoTaskRelatedIndexing({} as never, "task", {
      expectedContext: {} as never,
      seedPageUrls: [seed],
      relatedPageUrls: [],
      siteEvidence: {
        version: 1,
        complete: true,
        sampledPages: [seed],
        observations: [],
      },
    });

    expect(tx.projectSeoObservation.create).toHaveBeenCalledOnce();
    expect(state.queued).toEqual([false]);
  });
});
