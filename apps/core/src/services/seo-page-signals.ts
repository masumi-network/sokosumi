import { ssrfSafeFetch } from "@sokosumi/net";
import { Parser } from "htmlparser2";
import type { z } from "zod";
import { SEO_SERP_LANGUAGES } from "@/schemas/project-seo.schema";
import type { seoBriefSuggestionSchema } from "@/schemas/seo-audit-brief.schema";

type Suggestion = z.infer<typeof seoBriefSuggestionSchema>;
type Action = NonNullable<Suggestion["action"]>;

function locale(raw?: string) {
  const match = raw
    ?.trim()
    .match(/^([a-z]{2})(?:[-_](?:[a-z]{4}[-_])?([a-z]{2}))?$/i);
  const language = match?.[1].toLowerCase();
  if (!language || !SEO_SERP_LANGUAGES.has(language)) return;
  return match?.[2] ? language + "-" + match[2].toUpperCase() : language;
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
  const alternatives = new Set<string>();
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
        const target = URL.parse(attrs.href, address);
        if (lang && target && ["http:", "https:"].includes(target.protocol)) {
          if (target.href === address.href) primary ??= lang;
          if (alternatives.size < 12) alternatives.add(lang);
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
      if (skip) return;
      if (field === "title") title = (title + text).slice(0, 300);
      if (field === "h1") heading = (heading + text).slice(0, 300);
      if (field === "a" || field === "button")
        button = (button + text).slice(0, 100);
    },
    onclosetag(name) {
      if (skip) {
        skip--;
        return;
      }
      if (field !== name) return;
      if (field === "button" || field === "a") {
        const match = calls.find(([pattern]) => pattern.test(button.trim()));
        if (match) actions.add(match[1]);
      }
      field = "";
    },
  });
  parser.end(html);
  primary ??= ogLocale ?? locale(contentLanguage ?? "") ?? urlLocale;
  const locales = [
    ...new Set([...(primary ? [primary] : []), ...alternatives]),
  ].slice(0, 12);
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
    ...(locales.length && { locales }),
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
