import { CMO_DARK_PALETTE, DARK_PALETTE } from "./palette.js";

/**
 * Class hooks for the dark-mode override.
 *
 * Colours ship as inline styles so every client renders the light email
 * correctly. Inline styles beat a stylesheet, so the dark rules below carry
 * `!important`. Clients that ignore `prefers-color-scheme` keep the light
 * email, which stays legible.
 */
export const DARK_CLASS = {
  button: "sk-button",
  card: "sk-card",
  cut: "sk-cut",
  dot: "sk-dot",
  heading: "sk-heading",
  line: "sk-line",
  logo: "sk-logo",
  logoDark: "sk-logo-dark",
  logoLight: "sk-logo-light",
  link: "sk-link",
  page: "sk-page",
  panel: "sk-panel",
  pill: "sk-pill",
  quote: "sk-quote",
  rule: "sk-rule",
  solid: "sk-solid",
  spine: "sk-spine",
  stage: "sk-stage",
  text: "sk-text",
  textMuted: "sk-text-muted",
} as const;

/** CSS injected into `<head>`. Only the dark override lives here. */
export function darkModeCss(): string {
  const p = DARK_PALETTE;

  return `@media (prefers-color-scheme: dark) {
  .${DARK_CLASS.page} { background-color: ${p.pageBackground} !important; }
  .${DARK_CLASS.card} { background-color: ${p.surface} !important; border-color: ${p.cardBorder} !important; }
  .${DARK_CLASS.logo} { filter: invert(1) !important; }
  .${DARK_CLASS.heading} { color: ${p.textPrimary} !important; }
  .${DARK_CLASS.text} { color: ${p.textPrimary} !important; }
  .${DARK_CLASS.textMuted} { color: ${p.textMuted} !important; }
  .${DARK_CLASS.panel} { background-color: ${p.surfaceSubtle} !important; border-color: ${p.hairline} !important; }
  .${DARK_CLASS.quote} { border-left-color: ${p.quoteBar} !important; }
  .${DARK_CLASS.rule} { border-color: ${p.hairline} !important; }
  .${DARK_CLASS.link} { color: ${p.link} !important; }
  .${DARK_CLASS.spine} { background-color: ${p.accent} !important; }
  .${DARK_CLASS.solid} { background-color: ${p.accentSolid} !important; color: ${p.accentForeground} !important; }
}`;
}

/**
 * The dark override for CMO's emails: the same class hooks, CMO's colours.
 * The black lockup gives way to the white one.
 */
export function cmoDarkModeCss(): string {
  const p = CMO_DARK_PALETTE;

  return `@media (prefers-color-scheme: dark) {
  .${DARK_CLASS.page} { background-color: ${p.pageBackground} !important; color: ${p.text} !important; }
  .${DARK_CLASS.card} { background-color: ${p.surface} !important; border-color: ${p.line} !important; }
  .${DARK_CLASS.line} { border-color: ${p.line} !important; }
  .${DARK_CLASS.rule} { border-color: ${p.hairline} !important; }
  .${DARK_CLASS.heading} { color: ${p.ink} !important; }
  .${DARK_CLASS.text} { color: ${p.text} !important; }
  .${DARK_CLASS.textMuted} { color: ${p.textMuted} !important; }
  .${DARK_CLASS.link} { color: ${p.ink} !important; }
  .${DARK_CLASS.panel} { background-color: ${p.panel} !important; }
  .${DARK_CLASS.stage} { background-color: ${p.stage} !important; border-color: ${p.line} !important; }
  .${DARK_CLASS.pill} { background-color: ${p.pillFill} !important; color: ${p.pillText} !important; }
  .${DARK_CLASS.dot} { border-color: ${p.pillText} !important; }
  .${DARK_CLASS.button} { background-color: ${p.surface} !important; border-color: ${p.line} !important; }
  .${DARK_CLASS.cut} { border-color: ${p.surface} !important; }
  .${DARK_CLASS.logoLight} { display: none !important; }
  .${DARK_CLASS.logoDark} { display: block !important; max-height: none !important; overflow: visible !important; }
}`;
}
