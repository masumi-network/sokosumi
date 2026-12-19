import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  getEnv: () => ({
    BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
    CMO_APP_BASE_URL: "https://app.cmo.xyz",
    WEB_APP_BASE_URL: "https://app.sokosumi.com",
  }),
}));

const project = vi.hoisted(() => ({ findFirst: vi.fn() }));
const suggestion = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  default: { project, projectSeoSuggestion: suggestion },
}));

import { signCmoShareToken } from "@/lib/cmo-share-token";
import { signCmoStrategyShareToken } from "@/lib/cmo-strategy-share";
import {
  nextSiteBuilder,
  readSharedCmoSeoChanges,
} from "./cmo-seo-builder.service";

const PROJECT = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const PURPOSE = "cmo-seo-changes-share:v1";
const stored = {
  name: "Ana",
  email: "ana@example.com",
  linkVersion: 2,
  sentAt: "2026-12-19T10:00:00.000Z",
};

describe("nextSiteBuilder", () => {
  it("keeps the link and the send time when only the name changes", () => {
    expect(
      nextSiteBuilder(stored, { name: "Ana B", email: "ana@example.com" }),
    ).toEqual({ ...stored, name: "Ana B" });
  });

  it("replaces the link when the email changes or goes away", () => {
    expect(
      nextSiteBuilder(stored, { name: "Ben", email: "ben@example.com" }),
    ).toEqual({
      name: "Ben",
      email: "ben@example.com",
      linkVersion: 3,
      sentAt: null,
    });
    expect(nextSiteBuilder(stored, { name: null, email: null })).toMatchObject({
      email: null,
      linkVersion: 3,
    });
  });
});

describe("readSharedCmoSeoChanges", () => {
  const row = {
    id: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
    kind: "page_change",
    source: "cuso",
    title: "Say what you sell in the title",
    keyword: null,
    pageUrl: "https://example.com/",
    why: "Position 8 with 412 impressions and 3 clicks.",
    body: "Private note",
    newText: "Hand-made oak tables",
    currentText: "Home",
    element: "title",
    draft: null,
    evidence: [],
    status: "approved",
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    doneAt: null,
    verifiedAt: null,
  };

  it("shows the text to change and never the owner's reasons", async () => {
    project.findFirst.mockResolvedValue({
      name: "Oak",
      websiteUrl: "https://example.com",
      cmoSiteBuilder: stored,
    });
    suggestion.findMany.mockResolvedValue([row]);
    const shared = await readSharedCmoSeoChanges(
      signCmoShareToken(PURPOSE, { p: PROJECT, v: 2 }),
    );
    expect(shared?.changes).toEqual([
      {
        id: row.id,
        title: row.title,
        pageUrl: row.pageUrl,
        element: "title",
        currentText: "Home",
        newText: "Hand-made oak tables",
        note: null,
      },
    ]);
    expect(JSON.stringify(shared)).not.toContain("412");
    expect(suggestion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: PROJECT, kind: "page_change", status: "approved" },
      }),
    );
  });

  it("refuses a replaced link, a forged one and another kind of link", async () => {
    project.findFirst.mockResolvedValue({
      name: "Oak",
      websiteUrl: "https://example.com",
      cmoSiteBuilder: stored,
    });
    const old = signCmoShareToken(PURPOSE, { p: PROJECT, v: 1 });
    const live = signCmoShareToken(PURPOSE, { p: PROJECT, v: 2 });
    expect(await readSharedCmoSeoChanges(old)).toBeNull();
    expect(await readSharedCmoSeoChanges(`${live}x`)).toBeNull();
    expect(
      await readSharedCmoSeoChanges(
        signCmoStrategyShareToken({ projectId: PROJECT, strategyId: PROJECT }),
      ),
    ).toBeNull();
    expect(
      await readSharedCmoSeoChanges(
        signCmoShareToken("other", { p: PROJECT, v: 2 }),
      ),
    ).toBeNull();
  });
});
