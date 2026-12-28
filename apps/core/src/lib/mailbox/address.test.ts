import { describe, expect, it } from "vitest";

import { inboxDisplayName, isCusoAddress, parseSingleSender } from "./address";

/** The test's own oracle: an RFC 5322 dot-atom local part and an LDH domain. */
const ATEXT = "[a-z0-9!#$%&'*+\\-/=?^_`{|}~]";
const ACCEPTED = new RegExp(
  `^(?=[^@]{1,64}@)${ATEXT}+(?:\\.${ATEXT}+)*@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`,
);

describe("inboxDisplayName", () => {
  it.each([
    [{ from_name: " Ada ", name: "Sales" }, "Ada"],
    [{ from_name: "Ada 👩‍💻", name: "Sales" }, "Ada 👩‍💻"],
    [{ from_name: null, name: "Sales" }, "Sales"],
    // PostgreSQL stores neither.
    [{ from_name: "Ada\u0000", name: "Sales" }, "Sales"],
    [{ from_name: "Ada\ud800", name: "Sales" }, "Sales"],
    [{ from_name: "\u0000", name: "\u0000" }, ""],
  ])("of %j is %j", (inbox, name) => {
    expect(inboxDisplayName(inbox)).toBe(name);
  });
});

describe("isCusoAddress", () => {
  it.each([
    ["cuso@cmo.test", true],
    ["C.Uso+task@CMO.test", true],
    ["cuso@customer.test", false],
    ["sales@cmo.test", false],
    ["cuso2@cmo.test", false],
  ])("of %s is %s", (address, isCuso) => {
    expect(isCusoAddress(address, "cuso@cmo.test")).toBe(isCuso);
    expect(isCusoAddress(address, undefined)).toBe(false);
  });
});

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

  describe("local part: a dot-atom of atext only", () => {
    const at = (local: string) => parseSingleSender(`${local}@customer.test`);

    it.each([".ann", "ann.", "an..n", ".", "..", "a.b.", ".a.b", "a..b.c"])(
      "refuses the dot placement in %j",
      (local) => {
        expect(at(local)).toBeNull();
        expect(parseSingleSender(`Ann <${local}@customer.test>`)).toBeNull();
      },
    );

    it("takes a dot between any two characters", () => {
      for (let index = 1; index < 6; index += 1) {
        const local = `${"abcdef".slice(0, index)}.${"abcdef".slice(index)}`;
        expect(at(local)?.address).toBe(`${local}@customer.test`);
      }
    });

    it("takes 64 characters and refuses 65", () => {
      expect(at("a".repeat(64))?.address).toBe(
        `${"a".repeat(64)}@customer.test`,
      );
      expect(at("a".repeat(65))).toBeNull();
      expect(at(`${"a".repeat(32)}.${"b".repeat(31)}`)).not.toBeNull();
      expect(at(`${"a".repeat(32)}.${"b".repeat(32)}`)).toBeNull();
    });

    it("takes every atext special", () => {
      for (const char of "!#$%&'*+-/=?^_`{|}~")
        expect(at(`a${char}b`)?.address).toBe(`a${char}b@customer.test`);
    });

    it("refuses every character outside atext", () => {
      const atext = /[a-z0-9!#$%&'*+\-/=?^_`{|}~.]/;
      for (let code = 0; code < 0x250; code += 1) {
        const char = String.fromCharCode(code).toLowerCase();
        if (atext.test(char) || /[A-Z]/.test(String.fromCharCode(code)))
          continue;
        expect(at(`a${char}b`), `U+${code.toString(16)}`).toBeNull();
      }
    });
  });

  describe("domain: LDH labels", () => {
    const at = (domain: string) => parseSingleSender(`ann@${domain}`);

    it("takes 63-character labels and refuses 64", () => {
      expect(at(`${"a".repeat(63)}.test`)).not.toBeNull();
      expect(at(`${"a".repeat(64)}.test`)).toBeNull();
    });

    it("takes 253 characters and refuses 254", () => {
      const label = "a".repeat(61);
      const domain = `${label}.${label}.${label}.${label}.b`; // 4 * 62 + 1 = 249
      expect(at(`${domain}.cd`)).not.toBeNull(); // 252
      expect(at(`${domain}.cde`)).not.toBeNull(); // 253
      expect(at(`${domain}.cdef`)).toBeNull(); // 254
    });

    it.each([
      "customer",
      "-a.test",
      "a-.test",
      "a_b.test",
      ".test",
      "a.test.",
      "a..test",
    ])("refuses %s", (domain) => {
      expect(at(domain)).toBeNull();
    });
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
      "..",
      "!",
      "_",
      "~",
      "é",
      "a".repeat(40),
      "\t",
      "[",
      "]",
    ];
    let seed = 7;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let run = 0; run < 20_000; run += 1) {
      const value = Array.from(
        { length: 1 + (next() % 12) },
        () => parts[next() % parts.length],
      ).join("");
      const sender = parseSingleSender(value);
      if (!sender) continue;
      expect(sender.address).toMatch(ACCEPTED);
      // One address only, with a domain that survives unchanged.
      const unquoted = value.replace(/"(?:[^"\\]|\\.)*"/g, "");
      expect(unquoted.split("@")).toHaveLength(2);
      expect(sender.domain).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
      expect(unquoted.toLowerCase()).toContain(sender.address);
    }
  });
});
