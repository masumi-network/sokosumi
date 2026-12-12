import { describe, expect, it } from "vitest";

import { cusoEmailConfig } from "./config";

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
