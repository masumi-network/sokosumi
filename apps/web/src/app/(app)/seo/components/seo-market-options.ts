import { SEO_COUNTRIES } from "./seo-form-model";

/** The search languages Core accepts (`SEO_SERP_LANGUAGES`), without `iw`, the old code of Hebrew. */
const SEO_SEARCH_LANGUAGES =
  "af ak am ar az be bg bn bs ca cs cy da de ee el en es et eu fa fi fo fr fy ga gl gu ha he hi hr ht hu hy id ig is it ja ka kg kk km kn ko ky lg ln lo lt lv mg mi mk ml mn mr ms mt my ne nl no ny om pa pl ps pt qu rm rn ro ru rw sd si sk sl sn so sq sr st sv sw ta te tg th ti tk tl tn to tr uk ur uz vi wo xh yo zu".split(
    " ",
  );

export interface SeoMarketOption {
  value: string;
  label: string;
  /** What also finds the option: its code, and its name typed without accents. */
  keywords: string[];
}

function named(
  locale: string,
  type: "region" | "language",
  codes: readonly string[],
): SeoMarketOption[] {
  const names = new Intl.DisplayNames([locale], { type });
  return codes
    .map((value) => {
      let label = value;
      try {
        label = names.of(value) ?? value;
      } catch {
        // A code Intl does not accept is shown as saved.
      }
      // Spanish writes language names in lower case; an option starts with a capital.
      label = label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
      return {
        value,
        label,
        keywords: [value, label.normalize("NFD").replace(/\p{M}/gu, "")],
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label, locale));
}

/** A value saved before the list had it stays a choice, so opening the form never changes it. */
function withCurrent(codes: readonly string[], current: string) {
  return !current || codes.includes(current) ? codes : [...codes, current];
}

export function seoCountryOptions(locale: string, current: string) {
  return named(locale, "region", withCurrent(SEO_COUNTRIES, current));
}

export function seoLanguageOptions(locale: string, current: string) {
  return named(locale, "language", withCurrent(SEO_SEARCH_LANGUAGES, current));
}
