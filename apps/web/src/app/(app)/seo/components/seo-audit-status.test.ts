import { describe, expect, it } from "vitest";
import {
  SEO_AUDIT_LIST_REFRESH_MS,
  type SeoAuditLastCheck,
  seoAuditCheckState,
  seoAuditListRefetchMs,
  seoAuditRowState,
} from "./seo-audit-status";

const START = new Date("2026-11-25T10:00:00Z");
const check = (status: SeoAuditLastCheck["status"]): SeoAuditLastCheck => ({
  kind: "audit_full",
  status,
  createdAt: START,
  updatedAt: START,
});
const after = (minutes: number) => new Date(START.getTime() + minutes * 60_000);

describe("seoAuditCheckState", () => {
  it("says a requested check waits and a running one runs, until the longest check would have ended", () => {
    expect(seoAuditCheckState(check("requested"), after(1))).toBe("queued");
    expect(seoAuditCheckState(check("running"), after(179))).toBe("running");
  });

  it("says an open check runs late after three hours", () => {
    expect(seoAuditCheckState(check("running"), after(180))).toBe("late");
    expect(seoAuditCheckState(check("requested"), after(180))).toBe("late");
  });

  it("keeps a saved result or a failure whatever its age", () => {
    expect(seoAuditCheckState(check("completed"), after(600))).toBe("finished");
    expect(seoAuditCheckState(check("failed"), after(1))).toBe("failed");
  });
});

describe("seoAuditRowState", () => {
  it("says an Audit runs a check while another of its checks holds the slot after its newest check closed", () => {
    for (const lastCheck of [check("completed"), check("failed"), null])
      expect(
        seoAuditRowState(
          { lastCheck, hasActiveCheck: true, activeCheckNeedsAttention: false },
          after(1),
        ),
      ).toBe("running");
  });

  it("says an Audit needs attention while a check that holds its slot waits for the reader, whatever its newest check says", () => {
    for (const lastCheck of [
      check("failed"),
      check("running"),
      check("completed"),
      null,
    ])
      expect(
        seoAuditRowState(
          { lastCheck, hasActiveCheck: true, activeCheckNeedsAttention: true },
          after(1),
        ),
      ).toBe("attention");
  });

  it("keeps the newest check's own state while it is open, and without a slot", () => {
    expect(
      seoAuditRowState(
        {
          lastCheck: check("requested"),
          hasActiveCheck: true,
          activeCheckNeedsAttention: false,
        },
        after(1),
      ),
    ).toBe("queued");
    expect(
      seoAuditRowState(
        {
          lastCheck: check("running"),
          hasActiveCheck: true,
          activeCheckNeedsAttention: false,
        },
        after(180),
      ),
    ).toBe("late");
    expect(
      seoAuditRowState(
        {
          lastCheck: check("completed"),
          hasActiveCheck: false,
          activeCheckNeedsAttention: false,
        },
        after(1),
      ),
    ).toBe("finished");
    expect(
      seoAuditRowState(
        {
          lastCheck: null,
          hasActiveCheck: false,
          activeCheckNeedsAttention: false,
        },
        after(1),
      ),
    ).toBeNull();
  });
});

describe("seoAuditListRefetchMs", () => {
  const audit = (
    lastCheck: SeoAuditLastCheck | null,
    hasActiveCheck = false,
  ) => ({ lastCheck, hasActiveCheck });

  it("reads the list again while any Audit has a requested or running check", () => {
    expect(
      seoAuditListRefetchMs(
        [audit(check("completed")), audit(check("running")), audit(null)],
        after(1),
      ),
    ).toBe(SEO_AUDIT_LIST_REFRESH_MS);
    expect(seoAuditListRefetchMs([audit(check("requested"))], after(1))).toBe(
      SEO_AUDIT_LIST_REFRESH_MS,
    );
  });

  it("keeps reading while a sibling of a finished newest check holds the slot", () => {
    expect(
      seoAuditListRefetchMs([audit(check("completed"), true)], after(1)),
    ).toBe(SEO_AUDIT_LIST_REFRESH_MS);
    expect(
      seoAuditListRefetchMs([audit(check("running"), true)], after(600)),
    ).toBe(SEO_AUDIT_LIST_REFRESH_MS);
  });

  it("stops at a late check that holds no slot", () => {
    expect(seoAuditListRefetchMs([audit(check("running"))], after(180))).toBe(
      false,
    );
    expect(seoAuditListRefetchMs([audit(check("requested"))], after(600))).toBe(
      false,
    );
  });

  it("stops when every check finished or failed", () => {
    expect(
      seoAuditListRefetchMs(
        [audit(check("completed")), audit(check("failed")), audit(null)],
        after(1),
      ),
    ).toBe(false);
    expect(seoAuditListRefetchMs([], after(1))).toBe(false);
  });
});
