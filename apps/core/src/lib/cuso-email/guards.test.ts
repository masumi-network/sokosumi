import { describe, expect, it } from "vitest";

import { loopGuardReason } from "./guards";

const OWN = new Set(["cuso@sokosumi.com", "cuso@reply.sokosumi.com"]);

function mail(
  overrides: {
    from?: string;
    subject?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return {
    from: overrides.from ?? "ada@acme.com",
    subject: overrides.subject ?? "Next week's posts",
    headers: overrides.headers ?? {},
    ownAddresses: OWN,
  };
}

describe("loop and bulk guards", () => {
  it("lets a person's mail through", () => {
    expect(loopGuardReason(mail())).toBeNull();
    expect(
      loopGuardReason(mail({ headers: { "Auto-Submitted": "no" } })),
    ).toBeNull();
  });

  it("drops auto-replies by header or subject", () => {
    expect(
      loopGuardReason(mail({ headers: { "Auto-Submitted": "auto-replied" } })),
    ).toBe("auto_reply");
    expect(
      loopGuardReason(mail({ subject: "Out of office: back Monday" })),
    ).toBe("auto_reply");
  });

  it("drops bulk and list mail", () => {
    expect(loopGuardReason(mail({ headers: { Precedence: "bulk" } }))).toBe(
      "bulk",
    );
    expect(
      loopGuardReason(mail({ headers: { "list-id": "<news.acme.com>" } })),
    ).toBe("bulk");
  });

  it("drops machine senders and Cuso's own addresses", () => {
    expect(loopGuardReason(mail({ from: "MAILER-DAEMON@acme.com" }))).toBe(
      "automated_sender",
    );
    expect(loopGuardReason(mail({ from: "no-reply@acme.com" }))).toBe(
      "automated_sender",
    );
    expect(loopGuardReason(mail({ from: "Cuso@Sokosumi.com" }))).toBe(
      "own_address",
    );
    expect(
      loopGuardReason(mail({ from: "cuso+thread.abc@reply.sokosumi.com" })),
    ).toBe("own_address");
  });
});
