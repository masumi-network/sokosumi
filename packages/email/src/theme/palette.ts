/**
 * Every colour used by an email lives here.
 *
 * Values mirror the product tokens in `apps/web/src/app/globals.css`. The
 * source token is named next to each value so a later brand change has one
 * traceable path from the app to the inbox.
 */

export interface EmailPalette {
  /** Brand stripe down the card's leading edge. */
  accent: string;
  /** Text drawn on top of `accentSolid`. */
  accentForeground: string;
  /** Filled button background. */
  accentSolid: string;
  /** Border around the email card. */
  cardBorder: string;
  /** Divider lines inside the card. */
  hairline: string;
  /** Anchor colour for the copy-and-paste fallback URL. */
  link: string;
  /** Page background behind the card. */
  pageBackground: string;
  /** Left bar on a quoted message. */
  quoteBar: string;
  /** Email card background. */
  surface: string;
  /** Tinted panel: quote, fallback URL, field card. */
  surfaceSubtle: string;
  /** Headings and body copy. */
  textPrimary: string;
  /** Secondary copy: footer, labels, field names. */
  textMuted: string;
}

/**
 * Light palette. Default for every client.
 *
 * Iris Flower (`--primary`) is a fill under a Neutral 950 label, never text,
 * an edge or a thin mark, so it only fills the button. The spine, quote bar and
 * link take the neutral roles the app uses for the same jobs.
 */
export const LIGHT_PALETTE: EmailPalette = {
  accent: "#0c0c0c", // --secondary
  accentForeground: "#0c0c0c", // --primary-foreground
  accentSolid: "#ff51ff", // --primary
  cardBorder: "#e5e5e5", // --border
  hairline: "#e5e5e5", // --border
  link: "#171717", // --foreground, as the app's link variant
  pageBackground: "#f5f5f5", // --muted
  quoteBar: "#d4d4d4", // --control-border
  surface: "#ffffff", // --background
  surfaceSubtle: "#f5f5f5", // --card-background
  textPrimary: "#171717", // --foreground
  textMuted: "#525252", // --muted-foreground
};

/** Dark palette. Applied through `prefers-color-scheme` where the client supports it. */
export const DARK_PALETTE: EmailPalette = {
  accent: "#fafafa", // dark --secondary
  accentForeground: "#0c0c0c", // dark --primary-foreground
  accentSolid: "#d141d1", // dark --primary (Dark Iris)
  cardBorder: "#262626", // dark --border
  hairline: "#262626", // dark --border
  link: "#fafafa", // dark --foreground
  pageBackground: "#0c0c0c", // dark --background
  quoteBar: "#404040", // dark --control-border
  surface: "#171717", // dark --card-background
  surfaceSubtle: "#262626", // dark --accent
  textPrimary: "#fafafa", // dark --foreground
  textMuted: "#a3a3a3", // dark --muted-foreground
};

/**
 * CMO's own colours (`apps/cmo/design-system.md`). Its emails draw one thin
 * line, an Iris stage for Cuso and one hard Iris shadow, not Sokosumi's card.
 */
export interface CmoPalette {
  /** Behind Cuso's avatar, and nowhere else. */
  avatar: string;
  /** Divider inside a card. Solid in light: Outlook drops an rgba border. */
  hairline: string;
  /** Headings, links and the button's label. */
  ink: string;
  /** The 1px outline on every box. */
  line: string;
  /** The pill's dot: the email is for the reader, or needs them. */
  dotForYou: string;
  dotNeedsYou: string;
  /** Grey panel: reply note, code, address to paste. */
  panel: string;
  /** Page behind the card. */
  pageBackground: string;
  pillFill: string;
  pillText: string;
  /** The action button's hard shadow. Iris in both themes. */
  shadow: string;
  /** The Iris band Cuso stands on. */
  stage: string;
  surface: string;
  text: string;
  textMuted: string;
}

export const CMO_LIGHT_PALETTE: CmoPalette = {
  avatar: "#ffc8f0", // --peach
  hairline: "#dbdbdb", // --border, black at 14% on white
  ink: "#0c0c0c", // --line
  line: "#0c0c0c", // --line
  dotForYou: "#00d43b", // --ok
  dotNeedsYou: "#ffd300", // --warn
  panel: "#f5f5f5", // --surface
  pageBackground: "#f5f5f5", // --surface
  pillFill: "#0c0c0c", // --strip
  pillText: "#ffffff", // --strip-foreground
  shadow: "#ff51ff", // --iris
  stage: "#ff51ff", // --primary
  surface: "#ffffff", // --card
  text: "#171717", // --foreground
  textMuted: "#525252", // --muted
};

export const CMO_DARK_PALETTE: CmoPalette = {
  avatar: "#ffc8f0",
  hairline: "rgba(255,255,255,0.18)",
  ink: "#fafafa",
  line: "rgba(255,255,255,0.45)",
  dotForYou: "#00d43b",
  dotNeedsYou: "#ffd300",
  panel: "#171717",
  pageBackground: "#171717",
  pillFill: "#fafafa",
  pillText: "#0c0c0c",
  shadow: "#ff51ff",
  stage: "#d141d1",
  surface: "#0c0c0c",
  text: "#fafafa",
  textMuted: "#a3a3a3",
};
