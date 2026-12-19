import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZernioApiError, zernioRequest } from "@/clients/zernio.client";
import {
  enrollmentActionSchema,
  manageEnrollment,
} from "./cmo-managed-enrollment.service";

vi.mock("@/clients/zernio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/zernio.client")>()),
  zernioRequest: vi.fn(),
}));

const request = vi.mocked(zernioRequest);
const ctx = {
  projectId: "project-a",
  profileId: "private-profile",
  timeZone: "Europe/Prague",
  website: "https://example.com",
  save: vi.fn(async () => {}),
};
const applicant = {
  action: "apply",
  entityType: "individual",
  country: "US",
  industry: "software",
  legalName: "Jane Jones",
  contactName: "Jane Jones",
  contactEmail: "jane@example.com",
  acceptFee: true,
} as const;
const business = {
  id: "application",
  profileId: ctx.profileId,
  status: "approved",
  feeBps: 0,
  currency: "USD",
  contactEmail: applicant.contactEmail,
  contactEmailVerificationSentAt: null,
  contactEmailVerificationExpiresAt: null,
  infoRequest: null,
  decisionReason: null,
  vatId: "sensitive",
};
const email = {
  ...business,
  status: "awaiting_email_verification",
  contactEmailVerificationSentAt: "2026-03-01T10:00:00Z",
};
const account = {
  id: "managed-google",
  profileId: ctx.profileId,
  enrollmentId: business.id,
  platform: "googleads",
  accountId: "connection",
  platformAdAccountId: "1234567890",
  status: "active",
  state: "open",
  waitingFor: null,
};
const verification = {
  managedAdAccountId: account.id,
  enrollmentId: business.id,
  display: "handled",
  verified: true,
  stage: "verified",
  platformAdAccountId: account.platformAdAccountId,
};
const discovered = {
  id: "zernio-ad-id",
  platform: "google",
  platformAdAccountId: account.platformAdAccountId,
  currency: "USD",
};
const opened = {
  ...ctx,
  enrollmentId: business.id,
  managedAccountId: account.id,
};
const upload = {
  contentType: "application/pdf",
  uploadUrl: "https://upload.example.com/private",
  maxBytes: 10000000,
  documentKey: "workspace/private/document.pdf",
  expiresIn: 900,
};
const pagination = { hasMore: false, nextCursor: null };

function page(...data: unknown[]) {
  return { data, pagination };
}

function fixtureAccount(
  changes: Partial<typeof account> = {},
  checks: unknown[] = [verification],
) {
  request
    .mockResolvedValueOnce({ ...page(business), googleVerifications: checks })
    .mockResolvedValueOnce(page({ ...account, ...changes }));
}

beforeEach(() => {
  request.mockReset();
  ctx.save.mockClear();
});

describe("managed advertising enrollment", () => {
  it("only accepts new eligible applications with explicit fee consent and required documents", () => {
    for (const change of [
      { acceptFee: false },
      { entityType: "business" },
      { entityType: "business", vatId: "123456789" },
      { industry: "crypto" },
      { profileId: "other" },
      { accountId: "existing" },
      { registrationDocument: "individual" },
      { website: "https://spoof.example.com" },
    ])
      expect(
        enrollmentActionSchema.safeParse({ ...applicant, ...change }).success,
      ).toBe(false);
    expect(enrollmentActionSchema.safeParse(applicant).success).toBe(true);
  });

  it("saves the private application and exposes only the email challenge", async () => {
    request.mockResolvedValueOnce(page()).mockResolvedValueOnce(email);
    expect(await manageEnrollment(ctx, applicant)).toEqual({
      status: "email",
      email: applicant.contactEmail,
    });
    expect(ctx.save).toHaveBeenCalledWith({ enrollmentId: business.id });
    expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
      website: ctx.website,
      profileId: ctx.profileId,
      applyingFor: "client",
      currency: "USD",
      acceptFee: true,
    });
  });

  it("rejects foreign, forged and expired upload tokens before sending a document", async () => {
    request.mockResolvedValueOnce(upload);
    const ticket = await manageEnrollment(ctx, {
      action: "upload",
      contentType: "application/pdf",
    });
    const token = ticket.upload?.token ?? "";
    expect(ticket.upload?.url).toBe(upload.uploadUrl);
    const apply = {
      ...applicant,
      entityType: "business",
      vatId: "123456789",
      taxCertificate: token,
    } as const;
    for (const [projectId, taxCertificate] of [
      ["other", token],
      [ctx.projectId, upload.documentKey],
      [ctx.projectId, token + "x"],
    ]) {
      request.mockResolvedValueOnce(page());
      await expect(
        manageEnrollment({ ...ctx, projectId }, { ...apply, taxCertificate }),
      ).rejects.toThrow("Upload it again");
    }
    request.mockResolvedValueOnce(page()).mockResolvedValueOnce(email);
    await manageEnrollment(ctx, apply);
    expect(request.mock.calls.at(-1)?.[1]?.body).toMatchObject({
      taxCertificateKey: upload.documentKey,
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 901000);
    try {
      request.mockResolvedValueOnce(page());
      await expect(manageEnrollment(ctx, apply)).rejects.toThrow(
        "Upload it again",
      );
    } finally {
      clock.mockRestore();
    }
  });

  it("avoids adopting an application or account from a different profile", async () => {
    request.mockResolvedValueOnce(page({ ...business, profileId: "another" }));
    await expect(manageEnrollment(ctx, { action: "refresh" })).rejects.toThrow(
      "confirm",
    );
    fixtureAccount({ profileId: "another" });
    await expect(manageEnrollment(opened, { action: "open" })).rejects.toThrow(
      "confirm",
    );
    expect(ctx.save).not.toHaveBeenCalled();
  });

  it("allows a new application after rejection, but recovers it after an interrupted save", async () => {
    const rejected = { ...business, id: "prior", status: "rejected" };
    request
      .mockResolvedValueOnce(page(rejected))
      .mockResolvedValueOnce(email)
      .mockResolvedValueOnce(page(email, rejected));
    for (let i = 0; i < 2; i++) {
      expect(
        (
          await manageEnrollment(
            { ...ctx, enrollmentId: rejected.id },
            applicant,
          )
        ).status,
      ).toBe("email");
    }
    expect(
      request.mock.calls.filter(([, opts]) => opts?.method === "POST"),
    ).toHaveLength(1);
  });

  it("does not resend codes after approval or expose the submitted code", async () => {
    request
      .mockResolvedValueOnce(page(email))
      .mockRejectedValueOnce(new ZernioApiError(400, "invalid_field_value"));
    await expect(
      manageEnrollment(ctx, { action: "verify", code: "012345" }),
    ).rejects.toThrow("incorrect or expired");
    expect(request.mock.calls[1]?.[1]?.idempotencyKey).not.toContain("012345");
    request.mockResolvedValueOnce(page(business)).mockResolvedValueOnce(page());
    expect(await manageEnrollment(ctx, { action: "resend" })).toEqual({
      status: "approved",
    });
    expect(
      request.mock.calls.filter(([, opts]) => opts?.method === "POST"),
    ).toHaveLength(1);
  });

  it("binds a reply to the question the applicant actually saw", async () => {
    const infoRequest = {
      id: "r1",
      request: "What service?",
      requestedAt: null,
      answeredAt: null,
      answer: null,
    };
    const pending = { ...business, status: "pending", infoRequest };
    request
      .mockResolvedValueOnce(page(pending))
      .mockResolvedValueOnce(
        page({ ...pending, infoRequest: { ...infoRequest, id: "r2" } }),
      )
      .mockResolvedValueOnce(page(pending))
      .mockResolvedValueOnce({
        ...pending,
        infoRequest: { ...infoRequest, answer: "Software" },
      });
    const info = await manageEnrollment(ctx, { action: "refresh" });
    expect(info).toMatchObject({
      status: "info",
      message: infoRequest.request,
    });
    const answer = {
      action: "answer",
      question: info.question ?? "",
      note: "Software",
    } as const;
    await expect(manageEnrollment(ctx, answer)).rejects.toThrow("changed");
    expect(await manageEnrollment(ctx, answer)).toEqual({ status: "pending" });
    expect(request.mock.calls.at(-1)?.[1]?.body).toMatchObject({
      answer: "Software",
      requestId: "r1",
    });
  });

  it("does not open a new account if a nonzero fee appears", async () => {
    request.mockResolvedValueOnce(page({ ...business, feeBps: 500 }));
    await expect(manageEnrollment(ctx, { action: "open" })).rejects.toThrow(
      "fees",
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("recovers a queued account without duplicating a chargeable open", async () => {
    request
      .mockResolvedValueOnce(page(business))
      .mockResolvedValueOnce(page())
      .mockResolvedValueOnce({
        managedByZernio: true,
        waitingFor: "capacity",
        account: { ...account, currency: "USD", feeBps: 0 },
      });
    expect(await manageEnrollment(ctx, { action: "open" })).toEqual({
      status: "capacity",
    });
    request
      .mockResolvedValueOnce(page(business))
      .mockResolvedValueOnce(
        page({ ...account, state: "requested", waitingFor: "capacity" }),
      );
    expect(await manageEnrollment(ctx, { action: "open" })).toEqual({
      status: "capacity",
    });
    expect(
      request.mock.calls.filter(([, opts]) => opts?.method === "POST"),
    ).toHaveLength(1);
    expect(ctx.save).toHaveBeenCalledWith({
      enrollmentId: business.id,
      managedAccountId: account.id,
    });
  });

  it("does not leak unrelated or non-Google verification links", async () => {
    const check = {
      ...verification,
      display: "verify_with_google",
      link: "https://ads.google.com.evil.example/verify",
    };
    fixtureAccount({}, [check]);
    await expect(
      manageEnrollment(opened, { action: "refresh" }),
    ).rejects.toThrow("confirm");
    fixtureAccount({}, [{ ...check, enrollmentId: "another" }]);
    expect(await manageEnrollment(opened, { action: "refresh" })).toEqual({
      status: "provisioning",
    });
    fixtureAccount({}, [{ ...check, link: "https://ads.google.com/verify" }]);
    expect(await manageEnrollment(opened, { action: "refresh" })).toEqual({
      status: "google",
      link: "https://ads.google.com/verify",
    });
    expect(ctx.save).not.toHaveBeenCalled();
  });

  it("waits while Google checks the business even when the owner has nothing to do", async () => {
    fixtureAccount({}, [
      { ...verification, stage: "in_progress", verified: false },
    ]);
    expect(await manageEnrollment(opened, { action: "refresh" })).toMatchObject(
      { status: "pending" },
    );
    expect(ctx.save).not.toHaveBeenCalled();
    fixtureAccount({}, [
      { ...verification, stage: "not_asked", verified: false },
    ]);
    request.mockResolvedValueOnce(page(discovered));
    expect(await manageEnrollment(opened, { action: "refresh" })).toEqual({
      status: "ready",
    });
  });

  it("presents the missing document instead of allowing an unverified account", async () => {
    fixtureAccount({}, [
      {
        ...verification,
        display: "documents_needed",
        needs: ["representative_id"],
      },
    ]);
    expect(await manageEnrollment(opened, { action: "refresh" })).toEqual({
      status: "documents",
      needs: ["representative_id"],
    });
    expect(ctx.save).not.toHaveBeenCalled();
  });

  it("does not use a connection id or network id as the Zernio ad account id", async () => {
    fixtureAccount();
    request.mockResolvedValueOnce(
      page({ ...discovered, platformAdAccountId: "999" }),
    );
    await expect(
      manageEnrollment(opened, { action: "refresh" }),
    ).rejects.toThrow("confirm");
    expect(ctx.save).not.toHaveBeenCalled();
    fixtureAccount();
    request.mockResolvedValueOnce(page(discovered));
    expect(await manageEnrollment(opened, { action: "refresh" })).toEqual({
      status: "ready",
    });
    expect(ctx.save).toHaveBeenCalledWith({
      enrollmentId: business.id,
      managedAccountId: account.id,
      accountId: account.accountId,
      platformAdAccountId: account.platformAdAccountId,
      adAccountId: discovered.id,
    });
  });

  it("distinguishes an exhausted budget from a policy suspension", async () => {
    fixtureAccount({ state: "paused", status: "paused_budget" });
    request.mockResolvedValueOnce(page(discovered));
    expect(await manageEnrollment(opened, { action: "refresh" })).toMatchObject(
      { status: "paused", budgetPaused: true },
    );
    fixtureAccount({ state: "paused", status: "paused_budget" });
    request.mockResolvedValueOnce(page());
    expect((await manageEnrollment(opened, { action: "refresh" })).status).toBe(
      "provisioning",
    );
    fixtureAccount({ state: "paused", status: "paused_policy" });
    expect(
      (await manageEnrollment(opened, { action: "refresh" })).budgetPaused,
    ).toBeUndefined();
  });
});
