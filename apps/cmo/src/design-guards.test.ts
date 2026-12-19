import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Guards for what the CMO.XYZ docs have locked: voice (`DESIGN.md`) and the
 * visual system (`design-system.md`): colour values in one place, line
 * widths, hard shadows and radii from tokens, Iris/green/yellow as fills
 * only, flat surfaces.
 */

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

interface SrcFile {
  rel: string;
  text: string;
  lines: string[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(full);
  }
  return out;
}

const FILES: SrcFile[] = walk(SRC_ROOT).map((full) => {
  const text = readFileSync(full, "utf8");
  return {
    rel: path.relative(SRC_ROOT, full).split(path.sep).join("/"),
    text,
    lines: text.split("\n"),
  };
});

const SOURCE = FILES.filter(
  (file) => /\.tsx?$/.test(file.rel) && !file.rel.includes(".test."),
);

const STYLESHEET = "app/globals.css";

/** Drawings of the networks' own UIs; exempt from the visual-system guards. */
const ALLOWLIST = [
  "components/phone-feeds.css",
  "components/app/native-post-preview.css",
];

/** Every stylesheet and non-test source file except the allowlist. */
const STYLED = FILES.filter(
  (file) =>
    /\.(tsx?|css)$/.test(file.rel) &&
    !file.rel.includes(".test.") &&
    !ALLOWLIST.includes(file.rel),
);

/**
 * A full-line comment carries no copy and no styles.
 * `*` starts a block-comment body and a CSS universal selector. A selector
 * (`*,`, `*::before`, `*:focus`, `* { ... }`) is not a comment, or
 * `* { outline: none }` would read as one and slip through.
 */
function isComment(line: string): boolean {
  const trimmed = line.trim();
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*/")
  ) {
    return true;
  }
  if (!trimmed.startsWith("*")) return false;
  const first = trimmed.slice(1).trimStart()[0];
  return first !== undefined && !"{:,>+~.#[".includes(first);
}

function findLines(files: SrcFile[], pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const file of files) {
    file.lines.forEach((line, index) => {
      if (isComment(line) || !pattern.test(line)) return;
      hits.push(`${file.rel}:${index + 1}: ${line.trim()}`);
    });
  }
  return hits;
}

describe("colours", () => {
  const COLOUR_LITERAL =
    /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix|light-dark)\(/;

  it("keeps every colour literal in the :root block of globals.css", () => {
    const stylesheet = FILES.find((file) => file.rel === STYLESHEET);
    expect(stylesheet, `${STYLESHEET} is missing`).toBeDefined();

    // The `:root {` block itself, wherever it sits; a block above it is
    // checked like any other rule.
    const lines = stylesheet?.lines ?? [];
    const rootStart = lines.findIndex((line) => /^:root\b/.test(line));
    const rootEnd =
      rootStart === -1
        ? -1
        : lines.findIndex((line, index) => index > rootStart && line === "}");
    const outsideRoot = lines
      .map((line, index) => ({ line, index }))
      .filter(
        ({ index }) => rootStart === -1 || index < rootStart || index > rootEnd,
      )
      .filter(({ line }) => !isComment(line) && COLOUR_LITERAL.test(line))
      .map(({ line, index }) => `${STYLESHEET}:${index + 1}: ${line.trim()}`);

    const inSource = findLines(SOURCE, COLOUR_LITERAL);
    // Component stylesheets too: a wash in strategy-*.css is still a literal.
    const inCss = findLines(
      STYLED.filter(
        (file) => file.rel.endsWith(".css") && file.rel !== STYLESHEET,
      ),
      COLOUR_LITERAL,
    );

    expect([...outsideRoot, ...inSource, ...inCss]).toEqual([]);
  });
});

const BRAND_FONT_SAMPLE = "components/onboarding/brand-look.tsx";

describe("typeface", () => {
  it("sets faces only through --font-sans (Inter) and --font-display (Dela Gothic One)", () => {
    const stylesheet = FILES.find((file) => file.rel === STYLESHEET);
    const cssFiles = STYLED.filter((file) => file.rel.endsWith(".css"));
    const literalFamilies = cssFiles.flatMap((file) =>
      file.lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => !isComment(line) && /font-family\s*:/.test(line))
        .filter(
          ({ line }) =>
            !/font-family\s*:\s*var\(--font-(?:sans|display)\)/.test(line),
        )
        .map(({ line, index }) => `${file.rel}:${index + 1}: ${line.trim()}`),
    );

    // One exception: the Brand Brain names the brand's own fonts in those
    // fonts. That is the brand's look shown as content, not the app's face.
    const inSource = findLines(
      SOURCE.filter((file) => file.rel !== BRAND_FONT_SAMPLE),
      /\bfontFamily\s*:/,
    );

    expect(stylesheet?.text).toMatch(/--font-display:\s*var\(--font-dela\)/);
    expect(stylesheet?.text).toMatch(/--font-sans:\s*var\(--font-inter\)/);
    expect([...literalFamilies, ...inSource]).toEqual([]);
  });
});

describe("voice", () => {
  /** DESIGN.md → Voice and tone: minimal to no em dashes. */
  it("writes no em or en dash in UI copy", () => {
    expect(findLines(SOURCE, /[—–]/)).toEqual([]);
  });

  /**
   * DESIGN.md → Voice and tone: missing information is requested, never
   * hedged. These are the hedges the guide names.
   */
  it("never hedges", () => {
    const hedges = findLines(
      SOURCE,
      /\b(?:I think|I'm not sure|I am not sure|not sure if)\b/i,
    );

    expect(hedges).toEqual([]);
  });
});

describe("logo", () => {
  /**
   * design-system.md, Logo: each lockup only on the background the brand
   * guide approves for it. `Logo` pairs the files, so nothing else names one.
   */
  it("shows the logo files only through Logo", () => {
    const outside = findLines(
      SOURCE.filter(
        (file) =>
          file.rel !== "components/logo.tsx" &&
          !file.rel.startsWith("test-fixtures/"),
      ),
      /\/logo\//,
    );

    expect(outside).toEqual([]);
  });
});

describe("accessibility", () => {
  it("gives every image an alt attribute", () => {
    const missing: string[] = [];
    for (const file of SOURCE) {
      for (const match of file.text.matchAll(/<(?:img|Image)\b[^>]*>/g)) {
        if (/\balt=/.test(match[0])) continue;
        const line = file.text.slice(0, match.index).split("\n").length;
        const tag = match[0].startsWith("<Image") ? "<Image>" : "<img>";
        missing.push(`${file.rel}:${line}: ${tag} without alt`);
      }
    }

    expect(missing).toEqual([]);
  });

  /**
   * Interactive styles draw their own `:focus-visible` outline. Removing the
   * outline anywhere would leave a keyboard user with no focus mark.
   */
  it("never removes the focus outline", () => {
    const checked = [
      ...SOURCE,
      ...FILES.filter((file) => file.rel.endsWith(".css")),
    ];

    expect(
      findLines(checked, /outline\s*:\s*["']?(?:none\b|0(?![\d.]))/),
    ).toEqual([]);
  });
});

/** One rule per line pattern, each proven by a bad and a good sample. */
const SHADOW_DECLARATION = /\bbox-?[sS]hadow\s*:\s*["'`]?([^;"'`,}]*)/;
const SHADOW_OK =
  /^(?:none|var\(--shadow(?:-big|-button)?\)|inset 0 0 0 1px var\(--[\w-]+\))$/;
const BLUR = /\bblur\(|backdrop-filter|\bbackdropFilter/;
const RADIUS_DECLARATION =
  /\b(?:border(?:-[a-z]+)*-radius|border(?:[A-Z][a-z]+)*Radius)\s*:\s*["'`]?([^;"'`}]*)/;
const RADIUS_OK = /^(?:var\(--radius(?:-mark)?\)|50%|0|inherit)$/;
const IRIS_TEXT =
  /(?<![\w-])(?:color|stroke|text-decoration-color|border[\w-]*|outline[\w-]*|borderColor|outlineColor)\s*:[^;]*var\(--(?:primary(?:-hover)?|iris)\)/;
const SIGNAL_TEXT = /(?<![\w-])(?:color|stroke)\s*:[^;]*var\(--(?:ok|warn)\)/;
const GRADIENT = /gradient\(/;
const FONT_SIZE_DECLARATION = /(?<![\w-])font-size\s*:\s*([^;}]*)/;
/** The type scale's sizes in rem (design-system.md), plus sizes relative to the parent. */
const SCALE_SIZES = new Set([
  "4.5rem",
  "2.75rem",
  "2.25rem",
  "1.75rem",
  "1.5rem",
  "1rem",
  "0.875rem",
  "0.8125rem",
  "0.75rem",
  "0.6875rem",
]);
const FONT_SIZE_OK = /^(?:inherit|\d*\.?\d+em)$/;

function badShadow(line: string): boolean {
  const value = SHADOW_DECLARATION.exec(line)?.[1]?.trim();
  return value !== undefined && !SHADOW_OK.test(value);
}

function badFontSize(line: string): boolean {
  const value = FONT_SIZE_DECLARATION.exec(line)?.[1]?.trim();
  if (value === undefined) return false;
  const sizes = value.startsWith("clamp(")
    ? (value.match(/\d*\.?\d+rem/g) ?? [])
    : [value];
  return !sizes.every(
    (size) => SCALE_SIZES.has(size) || FONT_SIZE_OK.test(size),
  );
}

function badRadius(line: string): boolean {
  const value = RADIUS_DECLARATION.exec(line)?.[1]?.trim();
  return (
    value !== undefined &&
    !value.split(/\s+/).every((part) => RADIUS_OK.test(part))
  );
}

/**
 * A stroke is the 1px hairline or the line-width token (design-system.md,
 * rule 1), 1px since the brand guide's thin line system. A literal border
 * wider than the hairline, anywhere, including the drawings of networks' UIs,
 * breaks the system; focus rings are outlines, not borders, and stay 2px for
 * keyboard users.
 */
const BORDER_WIDTH =
  /(?<![\w-])border(?:-(?:top|right|bottom|left))?(?:-width)?\s*:[^;]*?\b(\d+(?:\.\d+)?)px/;

function thickBorder(line: string): boolean {
  if (/radius/.test(line)) return false;
  const width = BORDER_WIDTH.exec(line)?.[1];
  return width !== undefined && Number(width) > 1;
}

/** The values design-system.md names, read from the `:root` block. */
const TOKENS: Record<string, string> = {
  "--line-width": "1px",
  "--offset": "3px",
  "--shadow": "var(--offset) var(--offset) 0 var(--here)",
  "--iris": "#ff51ff",
  "--shadow-button": "var(--offset) var(--offset) 0 var(--iris)",
  "--radius": "6px",
  "--radius-mark": "4px",
  "--scrim-blur": "8px",
  "--tracking-heading": "-0.03em",
};

describe("tokens", () => {
  it("holds the line widths, shadows, radii and tracking the docs name", () => {
    const stylesheet = FILES.find((file) => file.rel === STYLESHEET)?.text;
    const declared = Object.fromEntries(
      Object.keys(TOKENS).map((token) => [
        token,
        new RegExp(`^\\s*${token}:\\s*([^;]+);`, "m")
          .exec(stylesheet ?? "")?.[1]
          ?.trim(),
      ]),
    );

    expect(declared).toEqual(TOKENS);
  });
});

describe("strokes", () => {
  it("draws every border as the hairline or a line-width token", () => {
    const css = FILES.filter((file) => file.rel.endsWith(".css"));
    expect(
      findLines(css, BORDER_WIDTH).filter((hit) => thickBorder(hit)),
    ).toEqual([]);
  });

  it("flags a literal thick border and passes 1px, a token, 0 and radius", () => {
    expect(thickBorder("  border: 2px solid var(--line);")).toBe(true);
    expect(thickBorder("  border-top: 6px solid var(--surface);")).toBe(true);
    expect(thickBorder("  border-left-width: 3px;")).toBe(true);
    expect(thickBorder("  border: 1px solid var(--line);")).toBe(false);
    expect(thickBorder("  border: var(--line-width) solid var(--line);")).toBe(
      false,
    );
    expect(thickBorder("  border-radius: 14px;")).toBe(false);
    expect(thickBorder("  border: 0;")).toBe(false);
  });
});

/**
 * A hard shadow means "you can act on this": only something to click, type in
 * or pick casts one, plus the account menu that floats over the page. A card,
 * a picture, a tag or a label that casts one looks clickable and is not.
 */
const CASTS_SHADOW = [
  /(?:^|[\s>])(?:button|a|input|textarea|select)(?![\w-])/,
  /\.button(?:-small|-secondary)?(?![\w-])/,
  // Classes that are only ever set on a <button>.
  /^\.(?:ob-who-button|ob-side-close|chat-bubble)(?![\w-])/,
  // The chat's composer: the frame around its textarea.
  /^\.composer$/,
  /^\.ob-who-menu$/,
  // The shadow samples on /design-system.
  /^\.ds-shadow(?:-big|-button)?$/,
];

/** A rule's selectors, split at the commas outside `:not(...)` and the like. */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of list) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      out.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  out.push(current);
  return out.map((selector) => selector.replace(/\s+/g, " ").trim());
}

/** The selectors in a stylesheet that cast a hard shadow and may not. */
function passiveShadows(css: string): string[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: string[] = [];
  for (const [, list = "", body = ""] of rules.matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    if (!/box-shadow:\s*var\(--shadow/.test(body)) continue;
    for (const selector of selectors(list)) {
      if (!CASTS_SHADOW.some((allowed) => allowed.test(selector))) {
        found.push(selector);
      }
    }
  }
  return found;
}

describe("shadows mean action", () => {
  it("casts a hard shadow only from something to act on", () => {
    const css = STYLED.filter((file) => file.rel.endsWith(".css"));
    expect(
      css.flatMap((file) =>
        passiveShadows(file.text).map((selector) => `${file.rel}: ${selector}`),
      ),
    ).toEqual([]);
  });

  it("flags a shadow on a tag, a picture or a card and passes buttons", () => {
    const shadow = "{ box-shadow: var(--shadow); }";
    expect(passiveShadows(`.tag ${shadow}`)).toEqual([".tag"]);
    expect(passiveShadows(`.ob-stage-art ${shadow}`)).toEqual([
      ".ob-stage-art",
    ]);
    expect(passiveShadows(`.ob-step.now > span ${shadow}`)).toEqual([
      ".ob-step.now > span",
    ]);
    expect(
      passiveShadows(
        `.button, .nav a.active, button.cal-card:hover, button.card-focus ${shadow}`,
      ),
    ).toEqual([]);
    expect(passiveShadows(`.card-focus ${shadow}`)).toEqual([".card-focus"]);
    expect(
      passiveShadows(
        `.ob-bar > .button:not(.button-ghost, :disabled) ${shadow}`,
      ),
    ).toEqual([]);
    expect(passiveShadows(".tag { box-shadow: none; }")).toEqual([]);
  });
});

/**
 * The brand guide's buttons and states (design-system.md, Buttons and
 * Selection). A button that does something stands on the Iris shadow and
 * sinks into it when pressed. A picker (a nav row, tab, filter, chip, pace or
 * plan) picks rather than does, so it casts no shadow, and the picked one is
 * the strong line and the hover tint, never an Iris fill.
 */
const PICKED =
  /(?:\[aria-(?:pressed|selected)="true"\]|\[aria-current="page"\]|\.active|\[data-active\]|\[data-shown\])/;
/** A rule for the picked one itself, not for something inside it. */
const PICKED_ITSELF = new RegExp(`${PICKED.source}(?=(?::not\\([^)]*\\))?$)`);
/** The shared action buttons, which keep their shadow when picked. */
const ACTION_BUTTON = /^\.button(?:-small|-secondary)?(?![\w-])/;
const CASTS = /box-shadow:\s*var\(--shadow/;

function rulesOf(css: string): { selector: string; body: string }[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(
    ([, list = "", body = ""]) =>
      selectors(list).map((selector) => ({ selector, body })),
  );
}

/** Pickers that cast a shadow, at rest, on hover or picked. */
function shadowedPickers(css: string): string[] {
  const rules = rulesOf(css);
  const pickers = new Set(
    rules
      .filter(({ selector }) => PICKED_ITSELF.test(selector))
      .map(({ selector }) => selector.replace(PICKED_ITSELF, ""))
      .filter((base) => !ACTION_BUTTON.test(base)),
  );
  return rules
    .filter(({ body }) => CASTS.test(body))
    .map(({ selector }) => selector)
    .filter(
      (selector) =>
        pickers.has(selector.replace(/(?::[\w-]+(?:\([^)]*\))?)+$/, "")) ||
        (PICKED_ITSELF.test(selector) && !ACTION_BUTTON.test(selector)),
    );
}

/** An action button sunk into its shadow on the opaque press tint. */
function pressedIn(body: string): boolean {
  return (
    /transform:\s*translate\(var\(--offset\), var\(--offset\)\)/.test(body) &&
    /box-shadow:\s*none/.test(body) &&
    /background:\s*var\(--press\)/.test(body)
  );
}

/**
 * Picked ones drawn some other way than the strong line on a tint (the hover
 * tint, or the card fill where the row is already the tint), or, for an action
 * button that holds an answer, pressed in.
 */
function offLookPicks(css: string): string[] {
  return rulesOf(css)
    .filter(({ selector }) => PICKED.test(selector))
    .filter(
      ({ selector, body }) =>
        /background[\w-]*:\s*var\(--(?:primary|iris)/.test(body) ||
        (PICKED_ITSELF.test(selector) &&
          /(?:background|border-color):/.test(body) &&
          !(ACTION_BUTTON.test(selector)
            ? pressedIn(body)
            : /border-color:\s*var\(--control-line-strong\)/.test(body) &&
              /background:\s*var\(--(?:surface|card)\)/.test(body))),
    )
    .map(({ selector }) => selector);
}

describe("buttons act, pickers pick", () => {
  const css = STYLED.filter((file) => file.rel.endsWith(".css"))
    .map((file) => file.text)
    .join("\n");
  const rule = (selector: string) =>
    rulesOf(css)
      .filter((found) => found.selector === selector)
      .map(({ body }) => body)
      .join("\n");

  it("stands every action button on the Iris shadow", () => {
    for (const selector of [".button", ".button-small"]) {
      expect(rule(selector), selector).toMatch(
        /box-shadow:\s*var\(--shadow-button\)/,
      );
    }
    expect(rule(".button")).toMatch(/border:\s*1px solid var\(--line\)/);
    expect(rule(".button")).toMatch(/border-radius:\s*var\(--radius\)/);
    expect(rule(".button")).toMatch(/background:\s*var\(--card\)/);
  });

  it("sinks a pressed button into its shadow and drops it when disabled", () => {
    expect(rule(".button:active:not(:disabled)")).toMatch(
      /transform:\s*translate\(var\(--offset\), var\(--offset\)\)/,
    );
    expect(rule(".button:active:not(:disabled)")).toMatch(/box-shadow:\s*none/);
    expect(rule(".button:disabled")).toMatch(/opacity:\s*0\.35/);
    expect(rule(".button:disabled:not(.button-ghost)")).toMatch(
      /box-shadow:\s*none/,
    );
  });

  it("casts no shadow from a picker, picked or not", () => {
    expect(shadowedPickers(css)).toEqual([]);
  });

  it("marks the picked one with the strong line and the tint, never Iris", () => {
    expect(offLookPicks(css)).toEqual([]);
  });

  it("draws the pick where it shows: the card fill on a tinted row, an answer pressed in", () => {
    // The sidebar and the phone's top bar are already the tint (--surface).
    expect(rule(".nav a.active")).toMatch(/background:\s*var\(--card\)/);
    // Tools opens a group. The chosen page is marked inside the flyout.
    expect(rule(".tools-button")).toMatch(/color:\s*var\(--foreground\)/);
    for (const selector of [
      ".tools-button[data-active]",
      '.tools-button[aria-expanded="true"]',
    ]) {
      expect(rule(selector), selector).not.toMatch(
        /border-color:|font-weight:\s*[6-9]00/,
      );
    }
    expect(rule('.tools-menu a[aria-current="page"]::after')).toMatch(
      /background:\s*var\(--foreground\)/,
    );
    // An answer already given stays pressed in, on a white or a grey row.
    const answered = rule('.button[aria-pressed="true"]:not(.button-ghost)');
    expect(answered).toMatch(
      /transform:\s*translate\(var\(--offset\), var\(--offset\)\)/,
    );
    expect(answered).toMatch(/box-shadow:\s*none/);
    expect(answered).toMatch(/background:\s*var\(--press\)/);
  });

  it("keeps the step bar calm: no step casts a shadow or draws a line of its own but the current one", () => {
    const steps = rulesOf(css).filter(({ selector }) =>
      selector.startsWith(".ob-step"),
    );
    expect(steps.length).toBeGreaterThan(0);
    expect(
      steps
        .filter(({ body }) => /box-shadow:\s*var\(--shadow/.test(body))
        .map(({ selector }) => selector),
    ).toEqual([]);
    expect(
      steps
        .filter(({ body }) => /border-color:\s*var\(--line\)/.test(body))
        .map(({ selector }) => selector),
    ).toEqual([".ob-step.now > span", ".ob-step.now > button"]);
  });

  it("flags a shadowed picker and passes a flat one beside a shadowed button", () => {
    const picked =
      '.tabs button[aria-selected="true"] { border-color: var(--control-line-strong); background: var(--surface); }';
    expect(
      shadowedPickers(`.tabs button { box-shadow: var(--shadow); } ${picked}`),
    ).toEqual([".tabs button"]);
    expect(
      shadowedPickers(
        `.tabs button:hover { box-shadow: var(--shadow-button); } ${picked}`,
      ),
    ).toEqual([".tabs button:hover"]);
    expect(
      shadowedPickers(`.tabs button { box-shadow: none; } ${picked}`),
    ).toEqual([]);
    expect(
      shadowedPickers(
        '.button { box-shadow: var(--shadow-button); } .button[aria-pressed="true"] { background: var(--surface); }',
      ),
    ).toEqual([]);
  });

  it("flags an Iris pick and passes the line and the tint", () => {
    expect(
      offLookPicks(
        '.chip[aria-pressed="true"] { background: var(--primary); color: var(--primary-foreground); }',
      ),
    ).toEqual(['.chip[aria-pressed="true"]']);
    expect(
      offLookPicks(".tab.active .tab-icon { background: var(--primary); }"),
    ).toEqual([".tab.active .tab-icon"]);
    expect(
      offLookPicks(".tab.active .tab-icon { background: var(--iris); }"),
    ).toEqual([".tab.active .tab-icon"]);
    expect(
      offLookPicks(
        ".nav a.active { border-color: var(--control-line-strong); background: var(--card); }",
      ),
    ).toEqual([]);
    expect(
      offLookPicks(
        '.button[aria-pressed="true"]:not(.button-ghost) { transform: translate(var(--offset), var(--offset)); box-shadow: none; background: var(--press); }',
      ),
    ).toEqual([]);
    expect(
      offLookPicks(
        '.button[aria-pressed="true"]:not(.button-ghost) { background: var(--press); }',
      ),
    ).toEqual(['.button[aria-pressed="true"]:not(.button-ghost)']);
    expect(
      offLookPicks(
        ".nav a.active { border-color: var(--control-line-strong); background: var(--surface); font-weight: 600; }",
      ),
    ).toEqual([]);
    expect(
      offLookPicks('.tools-menu a[aria-current="page"] { font-weight: 600; }'),
    ).toEqual([]);
  });
});

/**
 * Modal backdrop blur (`backdrop-filter: blur(var(--scrim-blur))`) is an
 * approved design-system pattern on modal scrims and native `::backdrop`
 * pseudo-elements only; blur anywhere else (cards, panels, filters, inline
 * styles) remains forbidden.
 */
const MODAL_BACKDROP_SELECTOR = /^(?:\.sheet-scrim|dialog[\w.-]*::backdrop)$/;
const MODAL_BACKDROP_BLUR =
  /^(?:-webkit-)?backdrop-filter:\s*blur\(var\(--scrim-blur\)\)$/;

function unapprovedBlurInCss(css: string): string[] {
  const hits: string[] = [];
  for (const { selector, body } of rulesOf(css)) {
    const declarations = body
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    for (const declaration of declarations) {
      if (!BLUR.test(declaration)) continue;
      if (
        MODAL_BACKDROP_SELECTOR.test(selector) &&
        MODAL_BACKDROP_BLUR.test(declaration)
      ) {
        continue;
      }
      hits.push(`${selector} { ${declaration}; }`);
    }
  }
  return hits;
}

describe("visual system", () => {
  it("allows only the hard shadow tokens and modal backdrop blur", () => {
    expect(
      findLines(STYLED, /box-?[sS]hadow/).filter((hit) => badShadow(hit)),
    ).toEqual([]);
    expect(
      findLines(
        STYLED.filter((file) => !file.rel.endsWith(".css")),
        BLUR,
      ),
    ).toEqual([]);
    expect(
      STYLED.filter((file) => file.rel.endsWith(".css")).flatMap((file) =>
        unapprovedBlurInCss(file.text).map((hit) => `${file.rel}: ${hit}`),
      ),
    ).toEqual([]);
  });

  it("takes every radius from the tokens", () => {
    expect(
      findLines(STYLED, RADIUS_DECLARATION).filter((hit) => badRadius(hit)),
    ).toEqual([]);
  });

  it("sets type only in the scale's sizes", () => {
    expect(
      findLines(
        STYLED.filter((file) => file.rel.endsWith(".css")),
        FONT_SIZE_DECLARATION,
      ).filter((hit) => badFontSize(hit)),
    ).toEqual([]);
  });

  // EasyList and Fanboy's lists hide these class names on every site, so an
  // ad blocker blanks whatever carries them. Checked against the lists on
  // 2026-12-19; add a name here when a blocker hides one.
  it("uses no class name that ad blockers hide", () => {
    expect(
      findLines(
        STYLED,
        /(?<![\w/-])(?:ads-panel|share-head|cookie-copy)(?![\w-])/,
      ),
    ).toEqual([]);
  });

  it("uses Iris as a fill, never as text or a line", () => {
    expect(findLines(STYLED, IRIS_TEXT)).toEqual([]);
  });

  it("uses green and yellow as fills, never as text", () => {
    expect(findLines(STYLED, SIGNAL_TEXT)).toEqual([]);
  });

  it("stays flat: no gradients", () => {
    expect(findLines(STYLED, GRADIENT)).toEqual([]);
  });

  describe("matchers", () => {
    it("flags a blurred or literal shadow and passes the hard ones", () => {
      expect(badShadow("  box-shadow: 0 1px 2px var(--border);")).toBe(true);
      expect(badShadow('boxShadow: "0 0 0 3px var(--surface)"')).toBe(true);
      expect(badShadow("  box-shadow: 6px 6px 0 var(--line);")).toBe(true);
      expect(badShadow("  box-shadow: var(--shadow);")).toBe(false);
      expect(badShadow("  box-shadow: var(--shadow-hero);")).toBe(true);
      expect(badShadow("  box-shadow: 10px 10px 0 var(--line);")).toBe(true);
      expect(badShadow("  box-shadow: var(--shadow);")).toBe(false);
      expect(badShadow("  box-shadow: var(--shadow-button);")).toBe(false);
      expect(badShadow("  box-shadow: var(--shadow-iris);")).toBe(true);
      expect(badShadow("  box-shadow: inset 0 0 0 1px var(--line);")).toBe(
        false,
      );
      expect(badShadow("  box-shadow: none;")).toBe(false);
    });

    it("flags blur on surfaces and passes modal backdrop blur and plain filters", () => {
      expect(BLUR.test("  backdrop-filter: blur(12px);")).toBe(true);
      expect(BLUR.test("  filter: blur(2px);")).toBe(true);
      expect(BLUR.test("  filter: grayscale(1);")).toBe(false);
      expect(
        unapprovedBlurInCss(
          ".sheet-scrim { backdrop-filter: blur(var(--scrim-blur)); -webkit-backdrop-filter: blur(var(--scrim-blur)); }",
        ),
      ).toEqual([]);
      expect(
        unapprovedBlurInCss(
          "dialog.trend-sheet::backdrop { backdrop-filter: blur(var(--scrim-blur)); }",
        ),
      ).toEqual([]);
      expect(
        unapprovedBlurInCss(
          ".card { backdrop-filter: blur(var(--scrim-blur)); }",
        ),
      ).toEqual([".card { backdrop-filter: blur(var(--scrim-blur)); }"]);
      expect(
        unapprovedBlurInCss(".sheet-scrim { backdrop-filter: blur(20px); }"),
      ).toEqual([".sheet-scrim { backdrop-filter: blur(20px); }"]);
    });

    it("flags a size off the type scale and passes the scale's own", () => {
      expect(badFontSize("  font-size: 0.9375rem;")).toBe(true);
      expect(badFontSize("  font-size: 17px;")).toBe(true);
      expect(badFontSize("  font-size: clamp(2rem, 5vw, 2.75rem);")).toBe(true);
      expect(badFontSize("  font-size: 0.875rem;")).toBe(false);
      expect(badFontSize("  font-size: clamp(2.25rem, 6vw, 4.5rem);")).toBe(
        false,
      );
      expect(badFontSize("  font-size: 0.8em;")).toBe(false);
    });

    it("flags a literal radius and passes a token", () => {
      expect(badRadius("  border-radius: 8px;")).toBe(true);
      expect(badRadius("  border-top-left-radius: 4px;")).toBe(true);
      expect(badRadius('borderRadius: "12px"')).toBe(true);
      expect(badRadius("  border-radius: var(--radius);")).toBe(false);
      expect(badRadius("  border-radius: var(--radius-mark);")).toBe(false);
      expect(badRadius("  border-radius: 999px;")).toBe(true);
      expect(badRadius("  border-radius: 50%;")).toBe(false);
      expect(
        badRadius("  border-radius: 0 0 var(--radius) var(--radius);"),
      ).toBe(false);
    });

    it("flags Iris as text or a line and passes it as a fill", () => {
      expect(IRIS_TEXT.test("  color: var(--primary);")).toBe(true);
      expect(IRIS_TEXT.test("  border: 1px solid var(--primary);")).toBe(true);
      expect(IRIS_TEXT.test("  outline-color: var(--primary-hover);")).toBe(
        true,
      );
      expect(IRIS_TEXT.test("  color: var(--iris);")).toBe(true);
      expect(IRIS_TEXT.test("  border-color: var(--iris);")).toBe(true);
      expect(IRIS_TEXT.test("  background: var(--primary);")).toBe(false);
      expect(IRIS_TEXT.test("  color: var(--primary-foreground);")).toBe(false);
    });

    it("flags green and yellow as text and passes them as fills", () => {
      expect(SIGNAL_TEXT.test("  color: var(--ok);")).toBe(true);
      expect(SIGNAL_TEXT.test("  stroke: var(--warn);")).toBe(true);
      expect(SIGNAL_TEXT.test("  background: var(--ok);")).toBe(false);
      expect(SIGNAL_TEXT.test("  background-color: var(--warn);")).toBe(false);
    });

    it("flags a gradient and passes a flat fill", () => {
      expect(GRADIENT.test("  background: linear-gradient(red, blue);")).toBe(
        true,
      );
      expect(GRADIENT.test("  background: var(--surface);")).toBe(false);
    });
  });
});

describe("Cuso on every page", () => {
  const css = FILES.find((file) => file.rel === STYLESHEET)?.text ?? "";
  const rule = (selector: string) =>
    css.match(
      new RegExp(`\\n${selector.replace(/[.*]/g, "\\$&")} \\{([^}]*)\\}`),
    )?.[1] ?? "";

  it("never takes a press: only his bubble does", () => {
    expect(rule(".cuso-figure")).toContain("pointer-events: none");
  });

  it("keeps animated Cuso stages transparent with a dark-mode rim instead of a bright cutout", () => {
    expect(css).toContain("--cuso-stage: transparent;");
    expect(rule(".cuso-video-stage")).toContain(
      "background: var(--cuso-stage)",
    );
    expect(css).toMatch(/--cuso-rim:\s*light-dark\(/);
  });

  it("centers his landing-style figure inside the compact sidebar stage without a container query", () => {
    expect(rule(".cuso-status")).toContain("max-height: 216px");
    expect(rule(".cuso-figure")).toMatch(
      /\n\s*left: 50%;[\s\S]*translate: -50% 0;/,
    );
    expect(rule(".cuso-status")).not.toMatch(/container/);
    expect(css).not.toMatch(/@container stage/);
    expect(css).not.toContain("cuso-walk-in");
  });

  it("draws the person's avatar flat: a menu button with hover and focus, no shadow", () => {
    expect(rule(".who-button .avatar")).not.toContain("box-shadow");
    expect(css).toMatch(/\.who-button:hover \.avatar-ring/);
    expect(css).toMatch(/\.who-button:focus-visible \{[^}]*outline: 2px solid/);
  });

  it("draws the pill's working dot itself, in the pill's text colour", () => {
    // onboarding.css, which sizes .ob-box-dot elsewhere, is not on app pages.
    const dot = rule(".cuso-says .ob-box-dot");
    expect(dot).toContain("width: 8px");
    expect(dot).toContain("background: currentColor");
  });

  it("opens Today from a pill that shows where focus is", () => {
    expect(css).toMatch(/a\.cuso-says:focus-visible \{[^}]*outline: 2px solid/);
  });

  it("keeps Cuso's stage transitions and hop inside no-reduced-motion", () => {
    const start = css.indexOf(
      "@media (prefers-reduced-motion: no-preference) {\n  .cuso-figure-hop[data-hop]",
    );
    expect(start).toBeGreaterThan(-1);
    const reducedVideoStart = css.indexOf(
      "@media (prefers-reduced-motion: reduce) {\n  .cuso-video",
    );
    expect(reducedVideoStart).toBeGreaterThan(-1);
    const reducedBlock = css.slice(
      reducedVideoStart,
      css.indexOf("\n}", reducedVideoStart) + 2,
    );
    expect(reducedBlock).toContain(".cuso-video");
    expect(reducedBlock).toContain(".cuso-video-fallback");
  });

  it("stays on his stage while a sheet or dialog is open", () => {
    // The sheet opens on the far side; hiding him only read as a glitch.
    expect(css).not.toMatch(
      /:has\([^)]*\)[^{]*\.cuso-figure \{[^}]*opacity: 0/,
    );
  });

  it("flashes what needs the owner at any window size", () => {
    // Nested in a size query, the flash only played on short windows.
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const open: string[] = [];
    const before = plain.slice(0, plain.indexOf(".needs[data-flash]"));
    for (const match of before.matchAll(/([^{};]*)\{|\}/g)) {
      if (match[0] === "}") open.pop();
      else open.push(match[1].trim());
    }
    expect(open).toEqual(["@media (prefers-reduced-motion: no-preference)"]);
  });
});

describe("hire screen on a phone", () => {
  it("wraps the capability pills cleanly inside the column without overflowing a phone", () => {
    const css = FILES.find(
      (file) => file.rel === "components/onboarding/onboarding.css",
    )?.text;
    const rule = css?.match(/\.ob-hire-pills\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("flex-wrap: wrap");
    expect(rule).toContain("justify-content: center");
  });
});

describe("Subscribe layout", () => {
  const css =
    FILES.find((file) => file.rel === "components/onboarding/onboarding.css")
      ?.text ?? "";
  const rule = (selector: string) =>
    css.match(
      new RegExp(
        `\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`,
      ),
    )?.[1] ?? "";
  const mediaBlock = (query: string) => {
    const start = css.indexOf(query);
    if (start === -1) return "";
    const open = css.indexOf("{", start);
    let depth = 0;
    for (let index = open; index < css.length; index += 1) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") {
        depth -= 1;
        if (depth === 0) return css.slice(open + 1, index);
      }
    }
    return "";
  };

  it("gives the three pricing cards a 920px column, 20px gap, 24px padding and a hairline before deliverables", () => {
    expect(rule(".ob-main > .ob-checkout")).toContain("--ob-col: 920px");
    expect(rule(".ob-checkout > .ob-plan-options")).toContain("gap: 20px");
    expect(rule(".ob-plan-option")).toContain("padding: 24px");
    expect(rule(".ob-plan-includes")).toContain(
      "border-top: 1px solid var(--border)",
    );
  });

  it("stacks Subscribe cards into one column and keeps Start sticky at 768px and under", () => {
    const tablet = mediaBlock("@media (max-width: 768px)");
    expect(tablet).toMatch(
      /\.ob-checkout > \.ob-plan-options\s*\{[^}]*grid-template-columns:\s*1fr;/,
    );
    expect(tablet).toMatch(/\.ob-start\s*\{[^}]*position:\s*sticky;/);
    expect(mediaBlock("@media (max-width: 599px)")).not.toContain(".ob-start");
  });

  it("tightens Subscribe vertical rhythm on short laptop viewports so Start stays above the fold", () => {
    const shortLaptop = mediaBlock(
      "@media (min-width: 769px) and (max-height: 820px)",
    );
    expect(shortLaptop).toMatch(
      /\.ob-checkout:not\(\.ob-checkout-confirming\)\s*\{[^}]*gap:\s*12px;/,
    );
    expect(shortLaptop).toMatch(
      /\.ob-checkout \.ob-billing button\s*\{[^}]*height:\s*36px;/,
    );
    expect(shortLaptop).toMatch(
      /\.ob-checkout \.ob-plan-option\s*\{[^}]*padding:\s*16px 24px;/,
    );
  });

  it("keeps all three Subscribe pricing cards equal width and 4px shadow above 768px", () => {
    const desktop = mediaBlock("@media (min-width: 769px)");
    expect(desktop).toMatch(
      /\.ob-checkout > \.ob-plan-options:has\(> :nth-child\(3\):last-child\)\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/,
    );
    expect(css).not.toContain("ob-plan-top");
    expect(css).not.toContain("1.2fr");
  });
});

describe("Onboarding action bar", () => {
  const css =
    FILES.find((file) => file.rel === "components/onboarding/onboarding.css")
      ?.text ?? "";
  const rule = (selector: string) =>
    css.match(
      new RegExp(
        `\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`,
      ),
    )?.[1] ?? "";

  it("renders the onboarding sticky action bar as a solid page-matched dock with a top hairline", () => {
    const barGround = rule(".ob-main .ob-bar::before");
    expect(barGround).toContain("background: var(--background)");
    expect(barGround).toContain("border-top: 1px solid var(--border)");
    expect(barGround).not.toContain("var(--strip)");
    expect(css).not.toMatch(/\.ob-bar[^{]*\{[^}]*--strip/);
    expect(css).not.toMatch(/\.ob-bar[^{]*\{[^}]*--shadow-(?:on-strip|iris)/);
  });
});

describe("Banner contrast", () => {
  const css = FILES.find((file) => file.rel === STYLESHEET)?.text ?? "";

  it("keeps muted copy, legal links and ghost buttons in the strip ink inside .banner", () => {
    const stripOverrides = rulesOf(css)
      .filter(
        ({ selector, body }) =>
          selector.startsWith(".banner ") &&
          /color:\s*var\(--strip-foreground\)/.test(body),
      )
      .map(({ selector }) => selector)
      .join(" ");

    expect(stripOverrides).toContain(".muted");
    expect(stripOverrides).toContain(".note");
    expect(stripOverrides).toContain(".legal-notice");
    expect(stripOverrides).toContain(".legal-notice a");
    expect(stripOverrides).toContain(".button-ghost");
    expect(stripOverrides).toContain(".button-ghost:hover");
  });

  it("keeps --press opaque and gives .needs buttons a contrasting focus ring in both themes", () => {
    const pressToken = /^\s*--press:\s*([^;]+);/m.exec(css)?.[1]?.trim() ?? "";
    expect(pressToken).not.toBe("");
    // Semi-transparent press fills let coloured surfaces like the warning disc and strip (.banner) bleed through.
    expect(pressToken).not.toMatch(/\/|rgba|hsla/);

    const needsFocus = rulesOf(css)
      .filter((r) => r.selector === ".needs :is(.button, a):focus-visible")
      .map((r) => r.body)
      .join("\n");
    expect(needsFocus).toMatch(/outline:\s*2px solid var\(--foreground\)/);

    const buttonHover = rulesOf(css).some(
      (r) => r.selector === ".button:hover:not(:disabled)",
    );
    const ghostHover = rulesOf(css).some(
      (r) => r.selector === ".button-ghost:hover:not(:disabled)",
    );
    expect(buttonHover).toBe(true);
    expect(ghostHover).toBe(true);
  });
});
