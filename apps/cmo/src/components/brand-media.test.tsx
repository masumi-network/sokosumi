import type { CmoBrandMedia } from "@sokosumi/core-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteGallery, siteFinds } from "./brand-media";

const media: CmoBrandMedia = {
  capturedAt: "2026-12-14T09:00:00Z",
  pages: [],
  sections: [],
  competitors: [],
  pictures: [],
  logos: { logo: null, dark: null, mark: null },
};

describe("SiteGallery videos", () => {
  it("plays each video from the site in place, on its still, under its heading", () => {
    const withVideos: CmoBrandMedia = {
      ...media,
      videos: [
        {
          url: "https://blob.example/Videos/01-product-demo.mp4",
          fileId: "f-video",
          title: "Product demo",
          pageUrl: "https://acme.io/",
          contentType: "video/mp4",
          durationSec: 12.5,
          poster: {
            url: "https://blob.example/Videos/01-product-demo-poster.jpg",
            fileId: "f-poster",
          },
        },
        {
          url: "https://blob.example/Videos/video-02.webm",
          fileId: "f-loop",
          title: "",
          pageUrl: "https://acme.io/pricing",
          contentType: "video/webm",
          durationSec: null,
          poster: null,
        },
      ],
    };
    expect(siteFinds(withVideos)).toBe(2);
    const html = renderToStaticMarkup(<SiteGallery media={withVideos} />);
    expect(html).toContain("<h3>Videos</h3>");
    expect(html).toContain(
      'poster="https://blob.example/Videos/01-product-demo-poster.jpg"',
    );
    expect(html).toContain('aria-label="Product demo"');
    expect(html).toContain(
      '<source src="https://blob.example/Videos/video-02.webm" type="video/webm"/>',
    );
    // A video without a still loads its first frame; one with a still loads nothing.
    expect(html.match(/preload="none"/g)).toHaveLength(1);
    expect(html.match(/preload="metadata"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="A video from the site"');
  });

  it("shows nothing for a capture from before videos were kept", () => {
    expect(siteFinds(media)).toBe(0);
    expect(renderToStaticMarkup(<SiteGallery media={media} />)).toBe("");
  });
});
