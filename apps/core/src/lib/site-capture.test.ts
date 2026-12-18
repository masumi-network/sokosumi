import { afterEach, describe, expect, it, vi } from "vitest";

import {
  findSections,
  findVideos,
  forwardedRequestHeaders,
} from "./site-capture";

const SCREEN = { width: 1440, height: 900 };

interface Fake {
  tagName: string;
  id: string;
  className: string;
  children: Fake[];
  scrollHeight: number;
  innerText: string;
  box: { top: number; width: number; height: number };
  getBoundingClientRect: () => { top: number; width: number; height: number };
  closest: () => null;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: () => Fake[];
}

/** A block of the page: its box, and how far its content runs. */
function block(
  box: { top: number; height: number; width?: number },
  children: Fake[] = [],
  options: { scrollHeight?: number; heading?: string } = {},
): Fake {
  const heading = options.heading
    ? block({ top: box.top, height: 40 }, [], {})
    : null;
  if (heading) heading.innerText = options.heading as string;
  const fake: Fake = {
    tagName: "DIV",
    id: "",
    className: "",
    children,
    scrollHeight: options.scrollHeight ?? box.height,
    innerText: options.heading ?? "",
    box: { width: SCREEN.width, ...box },
    getBoundingClientRect: () => fake.box,
    closest: () => null,
    querySelector: (selector) => (selector.startsWith("h1") ? heading : null),
    querySelectorAll: () => [],
  };
  return fake;
}

function onPage(body: Fake) {
  vi.stubGlobal("window", { innerHeight: SCREEN.height, scrollY: 0 });
  vi.stubGlobal("document", {
    body,
    documentElement: { clientWidth: SCREEN.width },
  });
  vi.stubGlobal("getComputedStyle", () => ({
    display: "block",
    visibility: "visible",
    position: "static",
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("findSections", () => {
  it("opens a screen-high wrapper whose content runs past it", () => {
    // buttondown.com: `h-full` keeps the wrapper one screen high.
    const sections = [
      block({ top: 0, height: 700 }, [], { heading: "Why is it hard?" }),
      block({ top: 700, height: 600 }, [], { heading: "Focused on you" }),
      block({ top: 1300, height: 800 }, [], { heading: "For businesses" }),
    ];
    onPage(
      block({ top: 0, height: 0 }, [
        block({ top: 0, height: SCREEN.height }, sections, {
          scrollHeight: 2100,
        }),
      ]),
    );
    expect(findSections(220, 10).map((section) => section.title)).toEqual([
      "Why is it hard?",
      "Focused on you",
      "For businesses",
    ]);
  });

  it("keeps a block of about a screen whole", () => {
    onPage(
      block({ top: 0, height: 0 }, [
        block({ top: 0, height: 800 }, [block({ top: 0, height: 400 })], {
          heading: "One hero",
        }),
      ]),
    );
    expect(findSections(220, 10)).toEqual([
      { kind: "hero", title: "One hero", y: 0, height: 800 },
    ]);
  });
});

interface FakeVideo {
  currentSrc?: string;
  src?: string;
  width?: number;
  height?: number;
  videoWidth?: number;
  videoHeight?: number;
  duration?: number;
  attributes?: Record<string, string>;
  sources?: { src: string; type?: string }[];
  heading?: string;
  caption?: string;
}

/** A page at https://acme.io/product with these videos and og:video tags. */
function onVideoPage(videos: FakeVideo[], ogVideos: string[] = []) {
  const attributesOf = (attributes: Record<string, string>) => ({
    getAttribute: (name: string) => attributes[name] ?? null,
  });
  const elements = videos.map((video) => ({
    currentSrc: video.currentSrc ?? "",
    src: video.src ?? "",
    videoWidth: video.videoWidth ?? 0,
    videoHeight: video.videoHeight ?? 0,
    duration: video.duration ?? Number.NaN,
    ...attributesOf(video.attributes ?? {}),
    getBoundingClientRect: () => ({
      width: video.width ?? 800,
      height: video.height ?? 450,
    }),
    querySelectorAll: () =>
      (video.sources ?? []).map((source) =>
        attributesOf({
          src: source.src,
          ...(source.type ? { type: source.type } : {}),
        }),
      ),
    closest: () =>
      video.caption
        ? { querySelector: () => ({ textContent: video.caption }) }
        : null,
    parentElement: {
      querySelector: () =>
        video.heading ? { textContent: video.heading } : null,
      parentElement: null,
    },
  }));
  vi.stubGlobal("location", { href: "https://acme.io/product" });
  vi.stubGlobal("document", {
    title: "Acme product",
    querySelectorAll: (selector: string) =>
      selector === "video"
        ? elements
        : ogVideos.map((content) => attributesOf({ content })),
  });
}

describe("findVideos", () => {
  it("reads a video's file, poster, size, length and the heading above it", () => {
    onVideoPage([
      {
        currentSrc: "https://cdn.acme.io/demo.mp4?token=1",
        videoWidth: 1920,
        videoHeight: 1080,
        duration: 12.34,
        attributes: { poster: "/img/demo-poster.jpg", "aria-label": "Demo" },
        heading: "  See it\n in action ",
      },
    ]);
    expect(findVideos(120, 6)).toEqual([
      {
        url: "https://cdn.acme.io/demo.mp4?token=1",
        posterUrl: "https://acme.io/img/demo-poster.jpg",
        title: "See it in action",
        alt: "Demo",
        width: 1920,
        height: 1080,
        durationSec: 12.3,
        pageUrl: "https://acme.io/product",
        contentType: "video/mp4",
      },
    ]);
  });

  it("takes the MP4 among a video's sources, and its lazy address when nothing loaded", () => {
    onVideoPage([
      {
        sources: [
          { src: "/media/loop.webm", type: "video/webm" },
          { src: "/media/loop", type: 'video/mp4; codecs="avc1"' },
          { src: "/media/loop.m3u8", type: "application/x-mpegURL" },
        ],
        caption: "The editor",
      },
      { attributes: { "data-video-src": "lazy/tour.mov" } },
    ]);
    expect(
      findVideos(120, 6).map(({ url, contentType, title }) => ({
        url,
        contentType,
        title,
      })),
    ).toEqual([
      {
        url: "https://acme.io/media/loop",
        contentType: "video/mp4",
        title: "The editor",
      },
      {
        url: "https://acme.io/lazy/tour.mov",
        contentType: "video/quicktime",
        title: null,
      },
    ]);
  });

  it("leaves out streams, blob and data addresses and tiny decorative videos", () => {
    onVideoPage([
      { currentSrc: "blob:https://acme.io/3f2a" },
      { src: "data:video/mp4;base64,AAAA" },
      { currentSrc: "https://cdn.acme.io/live/master.m3u8" },
      { currentSrc: "https://cdn.acme.io/dash/manifest.mpd" },
      { currentSrc: "https://acme.io/spinner.mp4", width: 48, height: 48 },
      { currentSrc: "https://acme.io/icon.mp4", width: 0, videoWidth: 64 },
      { sources: [{ src: "javascript:alert(1)", type: "video/mp4" }] },
    ]);
    expect(findVideos(120, 6)).toEqual([]);
  });

  it("keeps one copy of a file, the biggest on screen first, up to the limit", () => {
    onVideoPage(
      [
        { currentSrc: "https://acme.io/small.mp4", width: 300, height: 200 },
        {
          currentSrc: "https://acme.io/hero.mp4?v=2",
          width: 1200,
          height: 675,
        },
        { currentSrc: "https://acme.io/hero.mp4?v=3", width: 400, height: 225 },
        { currentSrc: "https://acme.io/mid.webm", width: 600, height: 400 },
      ],
      ["https://acme.io/hero.mp4"],
    );
    expect(findVideos(120, 2).map((video) => video.url)).toEqual([
      "https://acme.io/hero.mp4?v=2",
      "https://acme.io/mid.webm",
    ]);
  });

  it("reads og:video only when it names a file, not an embedded player", () => {
    onVideoPage(
      [],
      [
        "https://www.youtube.com/embed/abc123",
        "https://player.vimeo.com/video/42",
        "/media/launch.webm",
      ],
    );
    expect(findVideos(120, 6)).toEqual([
      {
        url: "https://acme.io/media/launch.webm",
        posterUrl: null,
        title: "Acme product",
        alt: null,
        width: null,
        height: null,
        durationSec: null,
        pageUrl: "https://acme.io/product",
        contentType: "video/webm",
      },
    ]);
  });
});

describe("forwardedRequestHeaders", () => {
  it("repeats what the browser accepts and nothing that identifies a visitor", () => {
    expect(
      forwardedRequestHeaders({
        accept: "image/avif,image/webp,*/*",
        "accept-language": "en-US",
        "user-agent": "Chrome",
        cookie: "session=1",
        authorization: "Bearer x",
        referer: "https://acme.io/",
      }),
    ).toEqual({
      accept: "image/avif,image/webp,*/*",
      "accept-language": "en-US",
      "user-agent": "Chrome",
    });
  });
});
