import { describe, expect, it } from "vitest";

import { cmoEmailFrom, cmoFounderEmailFrom, cusoEmailConfig } from "./config";

const ENV = {
  RESEND_INBOUND_WEBHOOK_SECRET: "whsec_x",
  CUSO_EMAIL_FROM: "Cuso@Sandbox.cmo.xyz",
  CUSO_EMAIL_INBOX_ID: "1d6d290f-2aca-4de9-86ea-e9e83c8e4964",
};

describe("Cuso email config", () => {
  it("is on only when all three variables are set", () => {
    expect(cusoEmailConfig(ENV)).toEqual({
      webhookSecret: "whsec_x",
      fromAddress: "cuso@sandbox.cmo.xyz",
      inboxId: "1d6d290f-2aca-4de9-86ea-e9e83c8e4964",
    });
    for (const name of Object.keys(ENV)) {
      expect(cusoEmailConfig({ ...ENV, [name]: undefined })).toBeNull();
    }
  });
});

describe("CMO email sender", () => {
  it("sends from noreply@ on Cuso's verified domain once his address is set", () => {
    expect(
      cmoEmailFrom({
        CUSO_EMAIL_FROM: "Cuso@Sandbox.cmo.xyz",
        RESEND_FROM_EMAIL: "noreply@sokosumi.com",
      }),
    ).toBe("CMO.XYZ <noreply@sandbox.cmo.xyz>");
  });

  it("keeps CMO's name on Core's address while Cuso email is off", () => {
    expect(
      cmoEmailFrom({
        CUSO_EMAIL_FROM: undefined,
        RESEND_FROM_EMAIL: "noreply@example.com",
      }),
    ).toBe("CMO.XYZ <noreply@example.com>");
  });
});

describe("Patrick's sender", () => {
  it("sends from patrick@ on Cuso's verified domain", () => {
    expect(
      cmoFounderEmailFrom({ CUSO_EMAIL_FROM: "Cuso@Sandbox.cmo.xyz" }),
    ).toBe("Patrick <patrick@sandbox.cmo.xyz>");
  });

  it("has no sender while Cuso email is off", () => {
    expect(cmoFounderEmailFrom({ CUSO_EMAIL_FROM: undefined })).toBeNull();
  });
});
