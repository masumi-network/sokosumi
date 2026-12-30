import { existsSync } from "node:fs";
import { join } from "node:path";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import type { ReactNode } from "react";
import { prerender } from "react-dom/static";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "@/../next.config";

const { linkProps } = vi.hoisted(() => ({
  linkProps: [] as Record<string, unknown>[],
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/link", () => ({
  default: ({
    prefetch,
    ...props
  }: React.ComponentProps<"a"> & { prefetch?: boolean }) => {
    linkProps.push({ prefetch, href: props.href });
    return <a {...props} />;
  },
}));
// Not the real provider: `prerender` would claim its context for the server
// renderer, and test files share modules.
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/auth/auth.server", () => ({ getSession: async () => null }));
vi.mock("@/i18n/client-message-boundary", () => ({
  ClientMessageBoundary: ({ children }: { children: ReactNode }) => children,
}));

import {
  AUTH_BACKGROUND_IMAGES,
  pickAuthBackgroundImage,
} from "./components/auth-background";
import AuthLayout, { instant } from "./layout";

/** The first HTML the server sends for `/signin`, before any script runs. */
async function firstHtml() {
  const { prelude } = await prerender(
    await AuthLayout({ children: <p>page</p> }),
  );
  const html = await new Response(prelude).text();
  return new DOMParser().parseFromString(html, "text/html");
}

describe("auth background image", () => {
  it("picks deterministically per UTC day and rotates across the catalog", () => {
    expect(AUTH_BACKGROUND_IMAGES.length).toBeGreaterThan(0);

    const morning = Date.UTC(2026, 11, 3, 8, 0, 0);
    const evening = Date.UTC(2026, 11, 3, 23, 59, 59);
    expect(pickAuthBackgroundImage(morning)).toBe(
      pickAuthBackgroundImage(evening),
    );

    const seen = new Set(
      AUTH_BACKGROUND_IMAGES.map((_, offset) =>
        pickAuthBackgroundImage(Date.UTC(2026, 11, 1 + offset, 12, 0, 0)),
      ),
    );
    expect(seen.size).toBe(AUTH_BACKGROUND_IMAGES.length);
  });

  it("ships optimized WebP background assets on disk", () => {
    for (const imagePath of AUTH_BACKGROUND_IMAGES) {
      expect(imagePath).toMatch(/\.webp$/);
      expect(existsSync(join(process.cwd(), "public", imagePath))).toBe(true);
    }
  });

  it("offers AVIF before WebP", async () => {
    expect(
      await nextConfig(PHASE_PRODUCTION_BUILD, { defaultConfig: {} }),
    ).toMatchObject({
      images: { formats: ["image/avif", "image/webp"] },
    });
  });
});

describe("auth page first HTML", () => {
  beforeEach(() => {
    linkProps.length = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("preloads only the day's background at high priority", async () => {
    for (const day of [3, 4]) {
      vi.setSystemTime(Date.UTC(2026, 11, day, 12));
      const page = await firstHtml();
      const image = encodeURIComponent(pickAuthBackgroundImage());

      const preloads = [
        ...page.querySelectorAll('link[rel="preload"][fetchpriority="high"]'),
      ];
      expect(preloads).toHaveLength(1);
      expect(preloads[0]?.getAttribute("imagesrcset")).toContain(image);
      // The panel is hidden below Tailwind's lg, so a phone downloads next to
      // nothing for it.
      expect(preloads[0]?.getAttribute("imagesizes")).toBe(
        "(max-width: 1023px) 0px, 50vw",
      );

      const background = page.querySelector(`aside img[src*="${image}"]`);
      expect(background?.getAttribute("fetchpriority")).toBe("high");
    }
  });

  it("does not prefetch Home from the logo, and keeps it 24px tall", async () => {
    const page = await firstHtml();

    expect(linkProps).toContainEqual({ href: "/", prefetch: false });
    expect(page.querySelector('a[href="/"]')?.classList).toContain("min-h-6");
  });

  // Vercel answers a POST to a prerendered shell with 405.
  it("stays out of the prerendered Instant shell", () => {
    expect(instant).toBe(false);
  });
});
