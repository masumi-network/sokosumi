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
    cusoAddress: "cuso@cmo.test",
  });
}

describe("replyTarget", () => {
  it("is the one From address when there is no Reply-To", () => {
    expect(target([FROM])).toEqual({
      recipient: "ann@customer.test",
      from: "ann@customer.test",
      replyAll: [],
      leftOff: [],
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
      replyAll: [],
      leftOff: [],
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
      replyAll: [],
      leftOff: [],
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

  it("answers all: To and Cc once each, without the Mailbox and the recipient", () => {
    expect(
      target([
        FROM,
        "To: Sales <Sales@CMO.test>, bob@customer.test,",
        "\tANN@customer.test",
        'Cc: "Smith, Eve" <Eve@Partner.TEST>, Bob@customer.test',
      ]),
    ).toMatchObject({
      recipient: "ann@customer.test",
      replyAll: ["bob@customer.test", "Eve@partner.test"],
      leftOff: [],
    });
  });

  it("names who it leaves off: Cuso, and an address it cannot read", () => {
    expect(
      target([
        FROM,
        "To: sales@cmo.test, undisclosed-recipients:;",
        "Cc: Cuso <Cu.so+x@cmo.test>, Team: a@b.test, c@d.test;, bob@cmo.test",
      ]),
    ).toMatchObject({
      replyAll: ["bob@cmo.test"],
      leftOff: [
        "undisclosed-recipients:;",
        "Cu.so+x@cmo.test",
        "Team: a@b.test, c@d.test;",
      ],
    });
  });

  it("answers at most ten people and names the rest", () => {
    const cc = Array.from({ length: 11 }, (_, i) => `p${i}@x.test`);
    const { replyAll, leftOff } = target([FROM, `Cc: ${cc.join(", ")}`]);
    expect(replyAll).toEqual(cc.slice(0, 9));
    expect(leftOff).toEqual(cc.slice(9));
  });

  it("answers nobody when the email takes no reply", () => {
    expect(target([FROM, "Precedence: bulk", "Cc: bob@x.test"])).toMatchObject({
      recipient: null,
      replyAll: [],
      leftOff: [],
    });
  });

  it("answers only who To and Cc name, not who else the email was delivered to", () => {
    expect(
      target([
        FROM,
        "To: list@customer.test",
        "Bcc: hidden@x.test",
        "Delivered-To: sales@cmo.test",
        "X-Original-To: envelope@x.test",
      ]),
    ).toMatchObject({ replyAll: ["list@customer.test"], leftOff: [] });
  });

  it.each<[string, string[], string[], string[]]>([
    [
      "repeated headers",
      ["Cc: a@x.test", "cc: b@x.test"],
      ["a@x.test", "b@x.test"],
      [],
    ],
    [
      "an escaped quote in a name",
      ['Cc: "A \\", b@x.test" <a@x.test>, c@x.test'],
      ["a@x.test", "c@x.test"],
      [],
    ],
    [
      "an encoded name",
      ["Cc: =?utf-8?q?M=C3=BCller=2C_Ann?= <a@x.test>"],
      ["a@x.test"],
      [],
    ],
    ["empty entries", ["To:", "Cc: , a@x.test, "], ["a@x.test"], []],
    [
      "a comment, which it does not read",
      ["Cc: a@x.test (A, b@x.test), c@x.test"],
      ["c@x.test"],
      ["a@x.test (A, b@x.test)"],
    ],
    [
      "a quote that never closes",
      ['Cc: a@x.test, "B <b@x.test>, c@x.test'],
      ["a@x.test"],
      ['"B <b@x.test>, c@x.test'],
    ],
    [
      "a route",
      ["Cc: <@r.test,@s.test:a@x.test>, b@x.test"],
      ["b@x.test"],
      ["<@r.test,@s.test:a@x.test>"],
    ],
  ])("splits To and Cc with %s", (_case, headers, replyAll, leftOff) => {
    expect(target([FROM, ...headers])).toMatchObject({ replyAll, leftOff });
  });
});
