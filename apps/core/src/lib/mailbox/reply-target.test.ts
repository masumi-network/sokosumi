import { describe, expect, it } from "vitest";

import { replyTarget } from "./reply-target";

const FROM = "From: Ann <ann@customer.test>";

function target(
  headers: string[],
  provider: {
    from?: string;
    replyTo?: string[];
    headers?: Record<string, string>;
  } = {},
) {
  return replyTarget({
    raw: Buffer.from([...headers, "", "Reply-To: body@evil.test"].join("\r\n")),
    provider: {
      from: provider.from ?? "Ann <ann@customer.test>",
      replyTo: provider.replyTo ?? [],
      subject: "Hi",
      headers: provider.headers ?? {},
    },
    ownAddress: "sales@cmo.test",
  });
}

describe("replyTarget", () => {
  it("is the one From address when there is no Reply-To", () => {
    expect(target([FROM])).toEqual({
      recipient: "ann@customer.test",
      from: "ann@customer.test",
    });
  });

  it("is the one Reply-To address, beside the From it differs from", () => {
    expect(
      target(
        [
          FROM,
          'Reply-To: "Ann <ann@customer.test>"',
          "\t<Collector@Other.TEST>",
        ],
        { replyTo: ["Collector@other.test"] },
      ),
    ).toEqual({
      recipient: "Collector@other.test",
      from: "ann@customer.test",
    });
  });

  it.each([
    ['"Smith, Ann" <ann@customer.test>', "Smith, Ann <ann@customer.test>"],
    // The name says an address too, and Resend shows the same text.
    [
      '"ann@customer.test" <ann@customer.test>',
      "ann@customer.test <ann@customer.test>",
    ],
    [
      "=?utf-8?q?M=C3=BCller=2C_Ann?= <ann@customer.test>",
      "Müller, Ann <ann@customer.test>",
    ],
  ])("agrees with Resend on %s shown as %s", (raw, from) => {
    expect(target([`From: ${raw}`], { from }).recipient).toBe(
      "ann@customer.test",
    );
  });

  it.each<[string, string[], Record<string, string>?]>([
    ["an automatic reply", ["Auto-Submitted: auto-replied"]],
    [
      "a second Auto-Submitted the flat headers hide",
      ["Auto-Submitted: auto-replied", "Auto-Submitted: no"],
      { "auto-submitted": "no" },
    ],
    ["a repeated Precedence", ["Precedence: bulk", "Precedence: first"]],
    ["a list", ["List-Id: <news.customer.test>"]],
    [
      "what only Resend's headers name",
      [],
      { "Auto-Submitted": "auto-replied" },
    ],
  ])("has no recipient for %s", (_case, headers, flat) => {
    expect(target([FROM, ...headers], { headers: flat }).recipient).toBeNull();
  });

  it("has no recipient when the header block does not end within the cap", () => {
    expect(target([FROM, `X-Pad: ${"x".repeat(1_000_001)}`])).toEqual({
      recipient: null,
      from: null,
    });
  });

  it.each<[string, string[], { from?: string; replyTo?: string[] }?]>([
    [
      "repeated Reply-To headers",
      [FROM, "Reply-To: a@x.test", "reply-to: a@x.test"],
      { replyTo: ["a@x.test"] },
    ],
    [
      "two Reply-To addresses",
      [FROM, "Reply-To: a@x.test, b@x.test"],
      { replyTo: ["a@x.test", "b@x.test"] },
    ],
    [
      "a Reply-To group",
      [FROM, "Reply-To: team:a@x.test;"],
      { replyTo: ["a@x.test"] },
    ],
    ["an empty Reply-To", [FROM, "Reply-To:"]],
    ["an unparseable Reply-To", [FROM, "Reply-To: nobody"]],
    ["several From addresses", ["From: ann@customer.test, bob@customer.test"]],
    ["repeated From headers", [FROM, FROM]],
    ["no From", ["Subject: Hi"]],
    [
      "a recipient on the Mailbox domain",
      [FROM, "Reply-To: cuso@CMO.test"],
      { replyTo: ["cuso@cmo.test"] },
    ],
    [
      "a recipient on a subdomain of it",
      [FROM, "Reply-To: x@mail.cmo.test"],
      { replyTo: ["x@mail.cmo.test"] },
    ],
    [
      "a Reply-To Resend reads differently",
      [FROM, "Reply-To: a@x.test"],
      { replyTo: ["other@x.test"] },
    ],
    [
      "a Reply-To Resend does not see",
      [FROM, "Reply-To: a@x.test"],
      { replyTo: [] },
    ],
    ["a Reply-To only Resend sees", [FROM], { replyTo: ["hidden@x.test"] }],
    [
      "a local part Resend shows in another case",
      [FROM, "Reply-To: Bob@x.test"],
      { replyTo: ["bob@x.test"] },
    ],
    [
      "an unquoted name that could be another address",
      [FROM, "Reply-To: =?utf-8?q?evil=40y=2Etest?= <a@x.test>"],
      { replyTo: ["evil@y.test <a@x.test>"] },
    ],
    [
      "several addresses Resend shows as one value",
      [FROM, "Reply-To: a@x.test"],
      { replyTo: ["b@y.test, <a@x.test>"] },
    ],
    ["a From Resend reads differently", [FROM], { from: "bob@customer.test" }],
  ])("has no recipient for %s", (_case, headers, provider) => {
    expect(target(headers, provider).recipient).toBeNull();
  });
});
