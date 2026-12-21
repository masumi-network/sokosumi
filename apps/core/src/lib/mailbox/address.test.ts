import { describe, expect, it } from "vitest";

import { parseSingleSender } from "./address";

describe("parseSingleSender", () => {
  it.each([
    ["ann@customer.test", "ann@customer.test"],
    ["Ann <Ann@Customer.TEST>", "ann@customer.test"],
    ['"Doe, Jane" <jane@customer.test>', "jane@customer.test"],
    ['"Re: Sales; team" <sales@customer.test>', "sales@customer.test"],
    [
      '"Ann \\"The Boss\\" <boss@evil.test>" <ann@customer.test>',
      "ann@customer.test",
    ],
    ["Ann <ann@bücher.test>", "ann@xn--bcher-kva.test"],
  ])("reads %s as %s", (value, address) => {
    expect(parseSingleSender(value)?.address).toBe(address);
  });

  it.each([
    "group:a@x.test;",
    "Group: <a@x.test>;",
    "undisclosed-recipients:;",
    "mailto:ann@customer.test",
    "Ann <mailto:ann@customer.test>",
    "MAILTO:ann@customer.test",
    "a@x.test, b@y.test",
    "a@x.test; b@y.test",
    "Doe, Jane <jane@customer.test>",
    '"unterminated <ann@customer.test>',
    '"Ann \\" <boss@evil.test>',
    "Ann <ann@customer.test> <b@y.test>",
    "a@x.test <b@y.test>",
    "Ann a@x.test <b@y.test>",
    "alice@customer.test/other",
    "Ann <alice@customer.test/other>",
    "alice@customer.test?x",
    "alice@-customer.test",
    "alice@customer..test",
    "alice@customer.test.",
    "alice@localhost",
    "<ann@customer.test",
    "ann",
    "@customer.test",
    "",
    "   ",
    null,
    undefined,
  ])("refuses %s", (value) => {
    expect(parseSingleSender(value)).toBeNull();
  });

  it("never returns an address holding a special, whatever the input", () => {
    const parts = [
      "a",
      "@",
      "x.test",
      ":",
      ";",
      ",",
      "<",
      ">",
      '"',
      "\\",
      " ",
      "mailto:",
      "group",
      "(",
      ")",
      "/",
      ".",
      "-",
      "b@y.test",
      "<b@y.test>",
    ];
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let run = 0; run < 5_000; run += 1) {
      const value = Array.from(
        { length: 1 + (next() % 12) },
        () => parts[next() % parts.length],
      ).join("");
      const sender = parseSingleSender(value);
      if (!sender) continue;
      expect(sender.address).toMatch(
        /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+$/,
      );
      // One address only, with a domain that survives unchanged.
      const unquoted = value.replace(/"(?:[^"\\]|\\.)*"/g, "");
      expect(unquoted.split("@")).toHaveLength(2);
      expect(sender.domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      expect(unquoted.toLowerCase()).toContain(sender.address);
    }
  });
});
