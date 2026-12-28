/**
 * Recognises the page a site's firewall shows an automated visitor instead of
 * the site itself. It only tells: nothing here answers, solves or avoids a
 * check. A site that turns us away is asked to let us in, or shown from
 * pictures we already have.
 */

/** Which firewall answered with its check or refusal, by its own headers. */
export function botCheckInHeaders(
  headers: Record<string, string>,
): string | null {
  if (/^(challenge|deny)/i.test(headers["x-vercel-mitigated"] ?? ""))
    return "vercel";
  if (/^challenge/i.test(headers["cf-mitigated"] ?? "")) return "cloudflare";
  if (/^(challenge|captcha)/i.test(headers["x-amzn-waf-action"] ?? ""))
    return "aws_waf";
  return null;
}

/** A check page says a few lines; a real page with a captcha form says more. */
export const BOT_CHECK_MAX_TEXT = 1_000;

/**
 * Runs in the page: which check it shows, for firewalls that answer 200.
 * Only a page with little to read counts, so a contact form with a captcha,
 * or an article about them, stays a page.
 */
export function findBotCheck(maxText: number): string | null {
  const text = (document.body?.innerText ?? "").trim();
  if (text.length > maxText) return null;
  const frames: [string, string][] = [
    ["datadome", 'iframe[src*="captcha-delivery.com"]'],
    ["imperva", 'iframe[src*="_Incapsula_Resource"]'],
    ["human", "#px-captcha"],
    [
      "cloudflare",
      "#challenge-form, #challenge-running, #challenge-error-text",
    ],
    ["siteground", 'meta[http-equiv="refresh"][content*="sgcaptcha"]'],
  ];
  for (const [by, selector] of frames)
    if (document.querySelector(selector)) return by;
  return /^(just a moment\W*|attention required! \| cloudflare|vercel security checkpoint|security checkpoint|human verification|are you (a )?human\??|verify(ing)? (that )?you are (a )?human\W*)$/i.test(
    document.title.trim(),
  )
    ? "unknown"
    : null;
}
