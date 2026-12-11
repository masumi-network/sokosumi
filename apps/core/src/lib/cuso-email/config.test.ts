import { describe, expect, it } from "vitest";

import { cusoEmailConfig, isForThisDeployment } from "./config";

const ENV = {
  RESEND_INBOUND_WEBHOOK_SECRET: "whsec_x",
  CUSO_EMAIL_FROM: "cuso@sokosumi.com",
  CUSO_EMAIL_REPLY_DOMAIN: "reply.sokosumi.com",
  CUSO_EMAIL_REPLY_SECRET: "r".repeat(32),
};

describe("Cuso email config", () => {
  it("is on only when all four variables are set", () => {
    expect(cusoEmailConfig(ENV)).toEqual({
      webhookSecret: "whsec_x",
      fromAddress: "cuso@sokosumi.com",
      replyDomain: "reply.sokosumi.com",
      replySecret: "r".repeat(32),
    });
    for (const name of Object.keys(ENV)) {
      expect(cusoEmailConfig({ ...ENV, [name]: undefined })).toBeNull();
    }
  });
});

describe("mail for this deployment", () => {
  const config = cusoEmailConfig(ENV)!;

  it("takes mail Resend delivered to the reply domain, the Google forward included", () => {
    expect(
      isForThisDeployment(
        { receivedFor: ["cuso@reply.sokosumi.com"], to: ["cuso@sokosumi.com"] },
        config,
      ),
    ).toBe(true);
    expect(
      isForThisDeployment(
        {
          receivedFor: ["CUSO+thread.sig@Reply.Sokosumi.com"],
          to: ["Cuso <cuso+thread.sig@reply.sokosumi.com>"],
        },
        config,
      ),
    ).toBe(true);
  });

  it("takes mail delivered to the public address", () => {
    expect(
      isForThisDeployment(
        { receivedFor: ["cuso@sokosumi.com"], to: ["cuso@sokosumi.com"] },
        config,
      ),
    ).toBe(true);
  });

  it("leaves another deployment's mail alone, whatever the To header says", () => {
    expect(
      isForThisDeployment(
        {
          receivedFor: ["cuso@reply-preview.sokosumi.com"],
          to: ["cuso@sokosumi.com"],
        },
        config,
      ),
    ).toBe(false);
  });

  it("falls back to the To header's reply-domain addresses when Resend names no recipient", () => {
    expect(
      isForThisDeployment(
        { receivedFor: [], to: ["cuso+thread.sig@reply.sokosumi.com"] },
        config,
      ),
    ).toBe(true);
    expect(
      isForThisDeployment(
        { receivedFor: [], to: ["cuso@sokosumi.com"] },
        config,
      ),
    ).toBe(false);
  });
});
