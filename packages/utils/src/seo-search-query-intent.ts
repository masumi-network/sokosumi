// A query can show what someone wants to do. It cannot establish that the named product is a rival.
export type QueryIntent =
  | "navigate"
  | "alternatives"
  | "compare"
  | "switch"
  | "price"
  | "reviews"
  | "general";

const compact = (value: string) => value.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
const normalized = (query: string) =>
  query.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

/** One address, optionally a full URL or a path. Avoid matching decimal prices and version numbers. */
function address(query: string) {
  if (!query.includes(".") || /\s/.test(query)) return null;
  let host: string;
  try {
    host = new URL(
      /^https?:\/\//.test(query) ? query : "https://" + query,
    ).hostname.replace(/\.$/, "");
  } catch {
    return null;
  }
  return host && /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(host) ? host : null;
}

/** Only an exact name seen as a domain in this read. Never treat every one-word query as a brand. */
export function domainNames(queries: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const raw of queries) {
    const host = address(normalized(raw));
    if (!host) continue;
    const label = host
      .split(".")
      .at(/\.(?:co|com|net|org)\.[a-z]{2}$/.test(host) ? -3 : -2);
    if (label && compact(label).length >= 4) names.add(compact(label));
  }
  return names;
}

export function searchQueryIntent(
  query: string,
  knownDomains?: ReadonlySet<string>,
): QueryIntent {
  const q = normalized(query);
  if (address(q) || knownDomains?.has(compact(q))) return "navigate";
  // A login takes precedence even if the product name includes a commercial term.
  if (
    /\b(?:log[ -]?in|sign[ -]?in|official (?:site|website)|forgot password|password reset|anmelden|einloggen|iniciar sesi[oó]n)\b/u.test(
      q,
    )
  ) {
    if (
      /\b(?:build|create|design|implement) (?:a )?(?:log[ -]?in|sign[ -]?in) (?:form|page|screen)\b/.test(
        q,
      )
    )
      return "general";
    return "navigate";
  }
  if (!q.includes(" ")) return "general";
  if (
    /\b(?:switch(?:ing)? from|migrat(?:e|ing|ion) from|wechsel(?:n)? von|migrar de)\b \S/.test(
      q,
    )
  )
    return "switch";
  if (
    /\S (?:alternatives?|alternativen|alternativas?)$/.test(q) ||
    /\b(?:alternatives? (?:to|for)|alternativen? (?:zu|für)|alternativas? (?:a|para)|cheaper than|günstiger als|más barato que) \S/u.test(
      q,
    )
  )
    return "alternatives";
  if (/\S (?:vs\.?|versus|compared (?:to|with)|gegen|frente a) \S/.test(q))
    return "compare";
  if (/\b(?:pricing|prices?|preise?|kosten|precios?|tarifas?)$/.test(q))
    return "price";
  if (/\b(?:reviews?|bewertungen?|erfahrungen|opiniones|reseñas)$/.test(q))
    return "reviews";
  return "general";
}

/** A search result is evidence of visibility. It does not by itself establish product fit. */
export function seoKeywordGuidance(
  row: { keyword: string; fit?: string | null; intent?: string | null },
  knownDomains?: ReadonlySet<string>,
) {
  const intent = searchQueryIntent(row.keyword, knownDomains);
  if (
    intent === "navigate" ||
    (intent === "general" &&
      /^(?:navigation(?:al)?|other brand)$/i.test(row.intent?.trim() ?? ""))
  )
    return "observe";
  if (row.fit === "partial") return "experiment";
  return undefined;
}

export function seoKeywordDomains(workspace: {
  keywords: readonly { keyword: string }[];
  competitors?: readonly {
    role: string;
    url: string;
    relevance?: string | null;
  }[];
  productCompetitors?: readonly {
    auditStatus?: string | null;
    host?: string | null;
    websiteUrl?: string | null;
  }[];
}) {
  return domainNames([
    ...workspace.keywords.map((row) => row.keyword),
    ...(workspace.competitors ?? [])
      .filter((row) => row.role === "competitor" && !row.relevance)
      .map((row) => row.url),
    ...(workspace.productCompetitors ?? [])
      .filter((row) => row.auditStatus !== "not_product")
      .map((row) => row.host || row.websiteUrl || ""),
  ]);
}
