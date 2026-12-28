import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "../..");

/** Dynamic APIs that must not appear in Instant loading shell *code*. */
const DYNAMIC_SHELL_API_RE =
  /\bcookies\s*\(|\bconnection\s*\(|\bgetTranslations\s*\(|\bgetSession\s*\(/;

function readApp(rel: string): string {
  return readFileSync(join(appDir, rel), "utf8");
}

/** Drop comments so "no connection()" docs do not false-positive the scan. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("mobile tab destinations Instant Nav contract", () => {
  const pages = [
    "(welcome)/home-page.tsx",
    "chat/page.tsx",
    "chat/rooms/page.tsx",
    "you/page.tsx",
    "you/company/page.tsx",
    "you/developer/page.tsx",
    "you/help/page.tsx",
    "you/legal/page.tsx",
  ] as const;

  const loadingShells = [
    "chat/loading.tsx",
    "chat/rooms/loading.tsx",
    "you/loading.tsx",
    "you/company/loading.tsx",
    "you/developer/loading.tsx",
    "you/help/loading.tsx",
    "you/legal/loading.tsx",
    "chat/components/chat-home-loading-view.tsx",
    "chat/components/chat-chats-loading-view.tsx",
    "chat/components/chat-chats-page-skeleton-host.tsx",
    "you/components/you-loading-view.tsx",
    "components/mobile-stacked-menu/mobile-stacked-menu-skeleton.tsx",
  ] as const;

  for (const rel of pages) {
    it(`${rel} does not soft-nav opt out of Instant`, () => {
      const source = readApp(rel);
      expect(source).not.toMatch(/export\s+const\s+instant\s*=\s*false/);
    });
  }

  for (const rel of loadingShells) {
    it(`${rel} stays sync (no cookies/connection/session/i18n)`, () => {
      const code = stripComments(readApp(rel));
      expect(code).not.toMatch(DYNAMIC_SHELL_API_RE);
    });
  }

  it("chat/loading.tsx default export returns ChatHomePageSkeleton", () => {
    const code = stripComments(readApp("chat/loading.tsx"));
    expect(code).toMatch(
      /export\s+default\s+function[\s\S]*?return\s+<\s*ChatHomePageSkeleton\s*\/>/,
    );
  });

  it("chat/rooms/loading.tsx default export returns ChatChatsPageSkeletonHost", () => {
    const code = stripComments(readApp("chat/rooms/loading.tsx"));
    expect(code).toMatch(
      /export\s+default\s+function[\s\S]*?return\s+<\s*ChatChatsPageSkeletonHost\s*\/>/,
    );
  });

  it("you/loading.tsx default export returns YouPageSkeleton", () => {
    const code = stripComments(readApp("you/loading.tsx"));
    expect(code).toMatch(
      /export\s+default\s+function[\s\S]*?return\s+<\s*YouPageSkeleton\s*\/>/,
    );
  });

  it("you/page.tsx Suspense fallback paints YouPageSkeleton", () => {
    const code = stripComments(readApp("you/page.tsx"));
    expect(code).toMatch(/fallback=\{\s*<\s*YouPageSkeleton\s*\/>\s*\}/);
  });

  it("You submenu loadings return MobileStackedMenuSkeleton", () => {
    for (const rel of [
      "you/company/loading.tsx",
      "you/developer/loading.tsx",
      "you/help/loading.tsx",
      "you/legal/loading.tsx",
    ] as const) {
      const code = stripComments(readApp(rel));
      expect(code).toMatch(
        /export\s+default\s+function[\s\S]*?return\s+<\s*MobileStackedMenuSkeleton\s*\/>/,
      );
    }
  });
});
