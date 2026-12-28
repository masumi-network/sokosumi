import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const PUBLIC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public",
);

function collectCssFiles(dir, prefix = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectCssFiles(full, rel));
    } else if (entry.name.endsWith(".css")) {
      files.push({ name: rel, text: readFileSync(full, "utf8") });
    }
  }
  return files;
}

const CSS_FILES = collectCssFiles(PUBLIC_DIR);

function rulesOf(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  for (const [, list = "", body = ""] of clean.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    for (const raw of list.split(",")) {
      const selector = raw.replace(/\s+/g, " ").trim();
      if (selector) out.push({ selector, body });
    }
  }
  return out;
}

describe("cmo-website button states and variants", () => {
  const homeCss = CSS_FILES.find((f) => f.name === "home.css")?.text ?? "";
  const homeRules = rulesOf(homeCss);
  const allRules = CSS_FILES.flatMap((file) =>
    rulesOf(file.text).map((rule) => ({ ...rule, file: file.name })),
  );

  it("drives .cmo-btn default, hover and active backgrounds from --btn-* custom properties", () => {
    const base = homeRules
      .filter((r) => r.selector === ".cmo-btn")
      .map((r) => r.body)
      .join("\n");
    const hover = homeRules
      .filter((r) => r.selector === ".cmo-btn:hover:not(:disabled)")
      .map((r) => r.body)
      .join("\n");
    const active = homeRules
      .filter((r) => r.selector === ".cmo-btn:active:not(:disabled)")
      .map((r) => r.body)
      .join("\n");

    expect(base).toMatch(/background:\s*var\(--btn-bg,\s*var\(--card\)\)/);
    expect(base).toMatch(/color:\s*var\(--btn-fg,\s*var\(--fg\)\)/);
    expect(hover).toMatch(
      /background:\s*var\(--btn-hover-bg,\s*var\(--btn-bg,\s*var\(--hover\)\)\)/,
    );
    expect(active).toMatch(
      /background:\s*var\(--btn-active-bg,\s*var\(--btn-bg,\s*var\(--press\)\)\)/,
    );
  });

  it("never lets a .cmo-btn--<variant> lose its hover or active background", () => {
    const variantBaseRules = allRules.filter((r) =>
      /^\.cmo-btn--[\w-]+$/.test(r.selector),
    );
    expect(variantBaseRules.length).toBeGreaterThanOrEqual(3);

    for (const rule of variantBaseRules) {
      // Setting raw `background:` on a variant gets clobbered by `.cmo-btn:hover` / `:active`.
      expect(
        rule.body,
        `${rule.file} ${rule.selector} must set --btn-bg instead of raw background`,
      ).not.toMatch(/(?<![\w-])background\s*:/);

      // Any variant that changes text color must also define explicit hover and active fills.
      if (/--btn-fg\s*:/.test(rule.body)) {
        expect(rule.body, `${rule.file} ${rule.selector} --btn-bg`).toMatch(
          /--btn-bg\s*:/,
        );
        expect(
          rule.body,
          `${rule.file} ${rule.selector} --btn-hover-bg`,
        ).toMatch(/--btn-hover-bg\s*:/);
        expect(
          rule.body,
          `${rule.file} ${rule.selector} --btn-active-bg`,
        ).toMatch(/--btn-active-bg\s*:/);
      }
    }

    // Shared .cmo-btn--quiet must live in home.css so /cli and /pricing both receive it.
    expect(
      homeRules.some((r) => r.selector === ".cmo-btn--quiet"),
    ).toBe(true);
  });

  it("keeps dark-mode overrides for theme-inverting .cmo-btn--dark hover and active fills", () => {
    const darkOverride = allRules
      .filter((r) => r.selector === '[data-theme="dark"] .cmo-btn--dark')
      .map((r) => r.body)
      .join("\n");

    expect(darkOverride).toMatch(/--btn-hover-bg\s*:/);
    expect(darkOverride).toMatch(/--btn-active-bg\s*:/);
  });

  it("never strips focus outlines or draws them in low-contrast Iris", () => {
    const badFocus = allRules.filter(
      (r) =>
        r.selector.includes(":focus-visible") &&
        (/outline\s*:\s*(?:none\b|0(?![\d.]))/.test(r.body) ||
          /outline[^;]*var\(--iris\)/.test(r.body)),
    );
    expect(badFocus).toEqual([]);
  });

  it("uses fixed high-contrast focus outlines on fixed-colour dark and pink surfaces", () => {
    const darkSurfaceFocus = allRules
      .filter(
        (r) =>
          r.selector === ".cli-copy-btn--term:focus-visible" ||
          r.selector === ".cli-mcp-tab:focus-visible",
      )
      .map((r) => r.body);
    expect(darkSurfaceFocus.length).toBe(2);
    for (const body of darkSurfaceFocus) {
      expect(body).toMatch(/outline:\s*2px solid #fff(?:fff)?/i);
    }

    const overlayFocus = allRules
      .filter(
        (r) =>
          r.selector === ".ticket-btn:focus-visible" ||
          r.selector === ".ticket-overlay__close:focus-visible",
      )
      .map((r) => r.body);
    expect(overlayFocus.length).toBe(2);
    for (const body of overlayFocus) {
      expect(body).toMatch(/outline:\s*2px solid #000(?:000)?/i);
    }
  });

  it("guards interactive hover/active rules on .cmo-btn and cookie buttons with :not(:disabled)", () => {
    const unguarded = allRules.filter(
      (r) =>
        /^(\.cmo-btn|\.cookie-actions button):(hover|active)$/.test(r.selector),
    );
    expect(unguarded).toEqual([]);
  });
});
