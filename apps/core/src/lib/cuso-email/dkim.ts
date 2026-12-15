import { type DNSResolver, dkimVerify } from "mailauth";

export interface AlignedDkimResult {
  verdict: "PASS" | "FAIL";
  /** The one author address of the From header, lowercased; null when there is not exactly one. */
  from: string | null;
  /** Domains of the signatures that verified and align with the From domain. */
  signingDomains: string[];
}

/**
 * Core's proof of who wrote an email (ADR 0093): at least one DKIM signature
 * on the raw MIME verifies and its `d=` domain shares the From domain's
 * organizational domain. SPF and Resend's verdicts are not used: Google's
 * forward breaks SPF alignment, and Resend's DKIM verdict names no domain.
 */
export async function verifyAlignedDkim(
  raw: Buffer,
  options: { resolver?: DNSResolver } = {},
): Promise<AlignedDkimResult> {
  const result = await dkimVerify(raw, {
    ...(options.resolver && { resolver: options.resolver }),
  });
  const [only, ...others] = result.headerFrom;
  const from =
    result.fromFields === 1 && only && others.length === 0
      ? only.toLowerCase()
      : null;
  const signingDomains = from
    ? result.results.flatMap(({ status }) =>
        status.result === "pass" && status.aligned ? [status.aligned] : [],
      )
    : [];
  return {
    verdict: signingDomains.length > 0 ? "PASS" : "FAIL",
    from,
    signingDomains,
  };
}
