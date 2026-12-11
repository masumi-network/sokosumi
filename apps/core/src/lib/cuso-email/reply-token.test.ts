import { describe, expect, it } from "vitest";

import { replyAddress, threadIdFromReplyAddress } from "./reply-token";

const SECRET = "s".repeat(32);
const DOMAIN = "reply.sokosumi.com";
const THREAD_ID = "019b0a6e-1d2c-7f00-8000-000000000001";

describe("thread token in the Reply-To address", () => {
  it("round-trips the thread id through the signed plus-address", () => {
    const address = replyAddress(THREAD_ID, { domain: DOMAIN, secret: SECRET });

    expect(address).toMatch(
      /^cuso\+[0-9a-f-]{36}\.[0-9a-f]{20}@reply\.sokosumi\.com$/,
    );
    expect(address.split("@")[0]?.length).toBeLessThanOrEqual(64);
    expect(
      threadIdFromReplyAddress(address, { domain: DOMAIN, secret: SECRET }),
    ).toBe(THREAD_ID);
  });

  it("reads the token whatever the case and display name", () => {
    const address = replyAddress(THREAD_ID, { domain: DOMAIN, secret: SECRET });

    expect(
      threadIdFromReplyAddress(`Cuso <${address.toUpperCase()}>`, {
        domain: DOMAIN,
        secret: SECRET,
      }),
    ).toBe(THREAD_ID);
  });

  it("refuses a token signed with another secret", () => {
    const address = replyAddress(THREAD_ID, {
      domain: DOMAIN,
      secret: "o".repeat(32),
    });

    expect(
      threadIdFromReplyAddress(address, { domain: DOMAIN, secret: SECRET }),
    ).toBeNull();
  });

  it("refuses an address on another domain, without a token or with a tampered id", () => {
    const address = replyAddress(THREAD_ID, { domain: DOMAIN, secret: SECRET });
    const options = { domain: DOMAIN, secret: SECRET };

    expect(
      threadIdFromReplyAddress(
        address.replace(DOMAIN, "reply-preview.sokosumi.com"),
        options,
      ),
    ).toBeNull();
    expect(threadIdFromReplyAddress(`cuso@${DOMAIN}`, options)).toBeNull();
    expect(
      threadIdFromReplyAddress(address.replace("0001.", "0002."), options),
    ).toBeNull();
  });
});
