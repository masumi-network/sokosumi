import { ssrfSafeFetch } from "@sokosumi/net";
import { Parser } from "htmlparser2";
import type { z } from "zod";
import {
  requestSeoAnalysisSchema,
  SEO_SERP_LANGUAGES,
} from "@/schemas/project-seo.schema";
import type { seoBriefSuggestionSchema } from "@/schemas/seo-audit-brief.schema";

type Suggestion = z.infer<typeof seoBriefSuggestionSchema>;
type Action = NonNullable<Suggestion["action"]>;

function locale(raw?: string) {
  const match = raw
    ?.trim()
    .match(/^([a-z]{2})(?:[-_](?:[a-z]{4}[-_])?([a-z]{2}))?$/i);
  const code = match?.[1].toLowerCase();
  // Search supports Norwegian under a single code for both written forms.
  const language = code === "nb" || code === "nn" ? "no" : code;
  if (!language || !SEO_SERP_LANGUAGES.has(language)) return;
  return match?.[2] ? language + "-" + match[2].toUpperCase() : language;
}

// Only use a text guess when several distinct common words agree. A menu,
// an isolated brand name or the same word repeated should not pick a market.
const languageCues = {
  de: "der die das ein eine deine dein für auf und oder mit aus ist nicht sich wir sie von zum",
  en: "the this that your you for and or with from is are our we can to of",
  es: "el los las una tus para con desde que por como del tu sus más",
  fr: "le les des une votre vos pour avec dans nous vous est sur et aux",
  it: "gli delle della tuo tua per con che del una siamo nel più questo",
  pt: "os uma seu sua seus para com nosso você são não mais das dos",
  nl: "het een voor met onze jouw van zijn wij deze dat ook niet op",
};

function languageFromCopy(text: string) {
  const words = new Set(text.toLowerCase().match(/\p{L}+/gu));
  const [best, next] = Object.entries(languageCues)
    .map(([language, cues]) => ({
      language,
      score: cues.split(" ").filter((word) => words.has(word)).length,
    }))
    .sort((a, b) => b.score - a.score);
  return best.score >= 4 && best.score >= next.score + 2
    ? best.language
    : undefined;
}

// A configurator by itself can just as easily be a free tool. Require a
// priced product on the same page before suggesting a purchase goal.
function hasPricedProduct(json: string, destinations: Set<string>): boolean {
  try {
    const data = JSON.parse(json);
    const nodes = Array.isArray(data)
      ? data
      : [data].concat(data?.["@graph"] ?? []);
    let priced = false;
    for (const product of nodes) {
      if (product?.["@type"] !== "Product") continue;
      for (const offer of [product.offers].flat()) {
        if (
          offer?.["@type"] !== "Offer" ||
          typeof offer.priceCurrency !== "string" ||
          !/^[A-Z]{3}$/.test(offer.priceCurrency) ||
          !["number", "string"].includes(typeof offer.price) ||
          !Number.isFinite(Number(offer.price)) ||
          Number(offer.price) <= 0
        )
          continue;
        priced = true;
        // A currency or a seller address does not establish a delivery market.
        for (const shipping of [offer.shippingDetails].flat()) {
          if (
            shipping?.doesNotShip === true ||
            shipping?.doesNotShip === "true"
          )
            continue;
          for (const region of [shipping?.shippingDestination].flat()) {
            for (const country of [region?.addressCountry].flat()) {
              if (
                destinations.size < 32 &&
                typeof country === "string" &&
                /^[a-z]{2}$/i.test(country)
              )
                destinations.add(country.toUpperCase());
            }
          }
        }
      }
    }
    return priced;
  } catch {
    return false;
  }
}

const calls: [RegExp, Action][] = [
  [/^(?:download|herunterladen|descargar|télécharger)\b/i, "download"],
  [
    /^(?:sign up|register|start (?:your )?free trial|registrieren|registrarse|inscr[ií]bete)\b/i,
    "sign up",
  ],
  [
    /^(?:buy now|add to (?:cart|bag)|jetzt kaufen|in den warenkorb|comprar|añadir al carrito|acheter)\b/i,
    "buy",
  ],
  [/^(?:book|schedule|demo buchen|reservar|réserver)\b/i, "book"],
  [
    /^(?:contact sales|vertrieb kontaktieren|contactar con ventas)\b/i,
    "contact sales",
  ],
  [/^(?:subscribe|abonnieren|suscribirse)\b/i, "subscribe"],
];

// Only explicit descriptions of intended readers. Never infer personal attributes.
const audienceCue =
  /\b(?:for|für|para|pour)\s+((?:small business owners|small businesses|startups|developers|designers|teachers|students|marketers|freelancers|agencies|teams|parents|creators|businesses|entrepreneurs|professionals|photographers|retailers|entwickler|unternehmen|selbstständige|agenturen|studierende|desarrolladores|empresas|estudiantes|profesionales|développeurs|entreprises)(?:\s+(?:and|und|y|et)\s+(?:teams|designers|developers|agencies|creators))?)\b/i;

export function seoPageSignals(
  url: string,
  html: string,
  contentLanguage?: string | null,
): Suggestion {
  const address = new URL(url);
  const path = address.pathname.split("/").filter(Boolean);
  const urlLocale = locale(path[0]);
  const section = path[urlLocale ? 1 : 0]?.toLowerCase();
  let primary: string | undefined;
  let ogLocale: string | undefined;
  let selfLocale: string | undefined;
  let copy = "";
  let structured: string | undefined;
  let priced = false;
  const destinations = new Set<string>();
  let customize = false;
  const alternatives = new Set<string>();
  const links = new Map<string, string>();
  let base: URL | undefined;
  let heading = "",
    title = "",
    description = "",
    button = "",
    audience: string | undefined;
  let skip = 0,
    field = "";
  const actions = new Set<Action>();
  const parser = new Parser({
    onopentag(name, attrs) {
      if (
        !skip &&
        name === "script" &&
        attrs.type?.toLowerCase() === "application/ld+json"
      )
        structured = "";
      if (
        skip ||
        ["script", "style", "nav", "footer", "template", "noscript"].includes(
          name,
        ) ||
        attrs.hidden !== undefined ||
        attrs["aria-hidden"] === "true"
      ) {
        skip++;
        return;
      }
      if (name === "html") primary = locale(attrs.lang);
      if (name === "base" && attrs.href && !base)
        base = URL.parse(attrs.href, address) ?? address;
      const meta = (attrs.name || attrs.property)?.toLowerCase();
      if (name === "meta") {
        if (meta === "og:locale") ogLocale = locale(attrs.content);
        if (meta === "description" || meta === "og:description")
          description ||= attrs.content?.slice(0, 500) ?? "";
        if (
          meta === "audience" &&
          attrs.content?.trim() &&
          attrs.content.length <= 120
        )
          audience = attrs.content.trim();
      }
      if (
        name === "link" &&
        attrs.rel?.toLowerCase().split(/\s+/).includes("alternate") &&
        attrs.href
      ) {
        const lang = locale(attrs.hreflang);
        const target = URL.parse(attrs.href, base ?? address);
        if (lang && target && ["http:", "https:"].includes(target.protocol)) {
          if (
            target.origin === address.origin &&
            target.pathname.replace(/\/$/, "") ===
              address.pathname.replace(/\/$/, "") &&
            target.search === address.search
          )
            selfLocale ??= lang;
          if (alternatives.size < 12) alternatives.add(lang);
          // Keep the declared public destination, never an inferred language path.
          // No follow-up fetch and no credentials, arbitrary query data or off-site links.
          target.hash = "";
          if (
            alternatives.has(lang) &&
            !links.has(lang) &&
            target.origin === address.origin &&
            !target.username &&
            !target.password &&
            target.href.length <= 2048 &&
            (!target.search ||
              /^\?(?:lang|locale|language)=[a-z]{2}(?:[-_][a-z]{2})?$/i.test(
                target.search,
              )) &&
            (target.pathname !== address.pathname ||
              target.search !== address.search)
          )
            links.set(lang, target.href);
        }
      }
      if (
        name === "title" ||
        name === "h1" ||
        name === "a" ||
        name === "button"
      ) {
        field = name;
        button = "";
      }
    },
    ontext(text) {
      if (structured !== undefined)
        structured = (structured + text).slice(0, 65536);
      if (skip) return;
      if (copy.length < 5000) copy += " " + text.slice(0, 5000 - copy.length);
      if (field === "title") title = (title + text).slice(0, 300);
      if (field === "h1") heading = (heading + text).slice(0, 300);
      if (field === "a" || field === "button")
        button = (button + text).slice(0, 100);
    },
    onclosetag(name) {
      if (name === "script" && structured !== undefined) {
        priced = hasPricedProduct(structured, destinations) || priced;
        structured = undefined;
      }
      if (skip) {
        skip--;
        return;
      }
      if (field !== name) return;
      if (field === "button" || field === "a") {
        const match = calls.find(([pattern]) => pattern.test(button.trim()));
        if (match) actions.add(match[1]);
        if (
          /^(?:(?:create|design|customize|personalize) your|(?:erstelle|gestalte|personalisiere) dein(?:e|en)?|(?:crea|diseña) tu|(?:créez|personnalisez) votre|(?:crée|personnalise) (?:ton|ta))\s+(?!account\b|konto\b|cuenta\b|compte\b)\S/i.test(
            button.trim(),
          )
        )
          customize = true;
      }
      field = "";
    },
  });
  parser.end(html);
  const headerLocale = locale(contentLanguage?.split(",")[0]);
  const language = languageFromCopy(description + " " + copy);
  primary ??= selfLocale ?? ogLocale ?? headerLocale ?? urlLocale ?? language;
  // Some translated pages keep the template's default html lang. Require
  // both a translated URL (or self link) and matching copy to overrule it.
  if (
    language &&
    [selfLocale, urlLocale].some((hint) => hint?.split("-")[0] === language) &&
    primary?.split("-")[0] !== language
  )
    primary = language;
  if (primary?.length === 2) {
    // A translated route or regional domain is more specific than a CMS's
    // default social preview locale (for example en_US on a UK storefront).
    const domain = address.hostname.split(".").at(-1)?.toUpperCase();
    const countryDomain =
      domain === "UK" ||
      requestSeoAnalysisSchema.shape.countryCode.safeParse(domain).success;
    primary =
      [
        selfLocale,
        urlLocale,
        headerLocale,
        countryDomain ? undefined : ogLocale,
      ].find((hint) => hint?.startsWith(primary + "-")) ?? primary;
  }
  if (customize && priced && actions.size === 0) actions.add("buy");
  const locales = [
    ...new Set([
      ...(primary ? [primary] : []),
      ...[...alternatives].filter((lang) => !primary?.startsWith(lang + "-")),
    ]),
  ].slice(0, 12);
  const alternatePages = locales.flatMap((locale) => {
    const url = links.get(locale);
    return url ? [{ locale, url }] : [];
  });
  const role = /^(pricing|plans|preise|precios)$/.test(section)
    ? "pricing"
    : /^(help|support|hilfe|ayuda)$/.test(section)
      ? "support"
      : /^(docs|documentation|guides|blog|learn|ratgeber)$/.test(section)
        ? "guide"
        : /^(products|product|shop|store|produkte|productos)$/.test(section)
          ? "product"
          : /^(compare|comparison|vergleich)$/.test(section)
            ? "comparison"
            : priced && customize
              ? "product"
              : undefined;
  const action =
    role === "guide" || role === "support"
      ? "read"
      : role === "pricing"
        ? "buy"
        : actions.size === 1
          ? [...actions][0]
          : null;
  const objective =
    role === "support"
      ? "support"
      : action === "read"
        ? "traffic"
        : action && ["buy", "book", "contact sales", "sign up"].includes(action)
          ? "sales"
          : undefined;
  audience ||= [heading, title, description]
    .map((value) => value.match(audienceCue)?.[1])
    .find(Boolean);
  return {
    action,
    ...(role && { role }),
    ...(objective && { objective }),
    ...(audience && { audience }),
    ...(primary && { primaryLocale: primary }),
    ...(destinations.size && { shippingCountries: [...destinations] }),
    ...(locales.length && { locales }),
    ...(alternatePages.length && { alternatePages }),
  };
}

export async function inspectSeoPage(url: string): Promise<Suggestion> {
  const address = new URL(url);
  address.search = "";
  address.hash = "";
  try {
    const response = await ssrfSafeFetch(address.href, {
      headers: { Accept: "text/html,application/xhtml+xml" },
      signal: AbortSignal.timeout(4000),
      maxResponseBytes: 2 * 1024 * 1024,
    });
    if (
      response.ok &&
      /^(text\/html|application\/xhtml\+xml)(;|$)/i.test(
        response.headers.get("content-type") ?? "",
      )
    ) {
      return seoPageSignals(
        address.href,
        await response.text(),
        response.headers.get("content-language"),
      );
    }
  } catch {
    // A slow or unreadable public page must not prevent manual setup.
  }
  return seoPageSignals(address.href, "");
}
