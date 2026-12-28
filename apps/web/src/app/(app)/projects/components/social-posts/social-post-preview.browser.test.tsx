import type { SocialPostMediaRef } from "@sokosumi/core-client";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import messages from "../../../../../../messages/en.json";
import { SocialPostPreview } from "./social-post-preview";

const ACCOUNT = { handle: "masumi", displayName: "Masumi", avatarUrl: null };

describe("Social post image layout", () => {
  it.each(
    [390, 1440].flatMap((width) =>
      (["x", "instagram"] as const).flatMap((provider) =>
        [
          { label: "wide", imageWidth: 1600, imageHeight: 900 },
          { label: "tall", imageWidth: 900, imageHeight: 1600 },
        ].map((image) => ({ width, provider, ...image })),
      ),
    ),
  )(
    "shows the complete $label image in the $provider card at $width px",
    async ({ width, provider, imageWidth, imageHeight, label }) => {
      await page.viewport(width, 1200);
      const media: SocialPostMediaRef = {
        pathname: `fixture/${label}.svg`,
        fileUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${imageWidth}" height="${imageHeight}"><rect width="100%" height="100%" fill="#ddd"/></svg>`)}`,
        name: `${label} image`,
        size: 100,
        mimeType: "image/svg+xml",
        kind: "image",
      };
      render(
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <div className="bg-card-background p-4">
            <SocialPostPreview
              account={ACCOUNT}
              className="max-w-xl"
              compact
              media={[media]}
              provider={provider}
              text="Launch post"
              timestamp={null}
            />
          </div>
        </NextIntlClientProvider>,
      );
      const image = screen.getByRole<HTMLImageElement>("img", {
        name: media.name,
      });
      // WebKit can cancel decode() while React finishes setting the source.
      await expect
        .poll(() =>
          [...document.images].every(
            (img) => img.complete && img.naturalWidth > 0,
          ),
        )
        .toBe(true);
      const box = image.getBoundingClientRect();
      const scale = Math.min(
        box.width / image.naturalWidth,
        box.height / image.naturalHeight,
      );
      expect(getComputedStyle(image).objectFit).toBe("contain");
      expect(image.naturalWidth).toBe(imageWidth);
      expect(image.naturalHeight).toBe(imageHeight);
      expect(box.width).toBeGreaterThan(0);
      expect(box.height).toBeGreaterThan(0);
      const contentWidth = image.naturalWidth * scale;
      const contentHeight = image.naturalHeight * scale;
      expect(contentWidth).toBeLessThanOrEqual(box.width + 0.01);
      expect(contentHeight).toBeLessThanOrEqual(box.height + 0.01);
      expect(contentWidth / contentHeight).toBeCloseTo(
        imageWidth / imageHeight,
      );
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(document.documentElement.scrollWidth).toBe(width);
    },
  );
});
