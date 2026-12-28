import { generateKeyPairSync } from "node:crypto";
import { dkimSign } from "mailauth";
import { describe, expect, it } from "vitest";

import { verifyAlignedDkim } from "./dkim";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const PUBLIC_KEY = publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");

/** DNS with one DKIM key per signing domain, selector `s1`. */
function resolver(...domains: string[]) {
  return async (name: string, type: string) => {
    if (
      type === "TXT" &&
      domains.some((domain) => name === `s1._domainkey.${domain}`)
    ) {
      return [[`v=DKIM1; k=rsa; p=${PUBLIC_KEY}`]];
    }
    throw Object.assign(new Error(`queryTxt ENOTFOUND ${name}`), {
      code: "ENOTFOUND",
    });
  };
}

function message(from: string, body = "Can you plan next week's posts?") {
  return [
    `From: Ada <${from}>`,
    "To: cuso@sokosumi.com",
    "Subject: Next week",
    "Date: Wed, 09 Dec 2026 10:00:00 +0000",
    "Message-ID: <m1@acme.com>",
    "",
    body,
    "",
  ].join("\r\n");
}

async function signed(raw: string, signingDomain: string) {
  const { signatures } = await dkimSign(raw, {
    signatureData: [
      {
        signingDomain,
        selector: "s1",
        privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
      },
    ],
  });
  return Buffer.from(signatures + raw);
}

describe("aligned DKIM", () => {
  it("passes a signature from the From domain", async () => {
    const raw = await signed(message("ada@acme.com"), "acme.com");

    await expect(
      verifyAlignedDkim(raw, { resolver: resolver("acme.com") }),
    ).resolves.toEqual({
      verdict: "PASS",
      from: "ada@acme.com",
      signingDomains: ["acme.com"],
    });
  });

  it("passes a subdomain signature in the relaxed sense", async () => {
    const raw = await signed(message("ada@acme.com"), "mail.acme.com");

    await expect(
      verifyAlignedDkim(raw, { resolver: resolver("mail.acme.com") }),
    ).resolves.toMatchObject({ verdict: "PASS", from: "ada@acme.com" });
  });

  it("fails a valid signature of an unrelated domain", async () => {
    const raw = await signed(message("ada@acme.com"), "forwarder.net");

    await expect(
      verifyAlignedDkim(raw, { resolver: resolver("forwarder.net") }),
    ).resolves.toEqual({
      verdict: "FAIL",
      from: "ada@acme.com",
      signingDomains: [],
    });
  });

  it("fails a changed body and an unsigned mail", async () => {
    const raw = await signed(message("ada@acme.com"), "acme.com");
    const tampered = Buffer.from(
      raw.toString().replace("next week's posts", "a wire transfer"),
    );

    await expect(
      verifyAlignedDkim(tampered, { resolver: resolver("acme.com") }),
    ).resolves.toMatchObject({ verdict: "FAIL" });
    await expect(
      verifyAlignedDkim(Buffer.from(message("ada@acme.com")), {
        resolver: resolver("acme.com"),
      }),
    ).resolves.toMatchObject({ verdict: "FAIL", from: "ada@acme.com" });
  });

  // GHSA-w88m-fc5q-62jj: other parsers end the From header at the break and
  // would show ada@acme.com on a mail that attacker.net signed.
  it.each([
    ["CRLF", "\r\n"],
    ["LF", "\n"],
  ])(
    "fails a From cut by a bare %s after signing",
    async (_name, lineBreak) => {
      const raw = await signed(
        message("ada@acme.com").replace(
          "From: Ada <ada@acme.com>",
          "From: ada@acme.com.attacker.net",
        ),
        "attacker.net",
      );
      const cut = Buffer.from(
        raw
          .toString()
          .replace("From: ada@acme.com", `From: ada@acme.com${lineBreak}`),
      );
      const options = { resolver: resolver("attacker.net") };

      await expect(verifyAlignedDkim(raw, options)).resolves.toMatchObject({
        verdict: "PASS",
        from: "ada@acme.com.attacker.net",
      });
      await expect(verifyAlignedDkim(cut, options)).resolves.toMatchObject({
        verdict: "FAIL",
        signingDomains: [],
      });
    },
  );

  it("passes a From folded in transit", async () => {
    const raw = await signed(message("ada@acme.com"), "acme.com");
    const folded = Buffer.from(
      raw.toString().replace("From: Ada <", "From: Ada\r\n <"),
    );

    await expect(
      verifyAlignedDkim(folded, { resolver: resolver("acme.com") }),
    ).resolves.toEqual({
      verdict: "PASS",
      from: "ada@acme.com",
      signingDomains: ["acme.com"],
    });
  });

  it("fails a mail with more than one author", async () => {
    const raw = await signed(
      message("ada@acme.com").replace(
        "From: Ada <ada@acme.com>",
        "From: Ada <ada@acme.com>, Bob <bob@acme.com>",
      ),
      "acme.com",
    );

    await expect(
      verifyAlignedDkim(raw, { resolver: resolver("acme.com") }),
    ).resolves.toMatchObject({ verdict: "FAIL", from: null });
  });
});
