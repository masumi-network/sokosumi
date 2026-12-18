import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser } from "puppeteer-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runFfmpeg } from "@/lib/ffmpeg";
import {
  LAUNCH_MAX_PART_BYTES,
  type LaunchScene,
  launchPartName,
} from "./launch-film";
import {
  assembleLaunchFilm,
  LAUNCH_SCENE_CSP,
  renderLaunchPart,
} from "./launch-film-render";

vi.mock("@/lib/ffmpeg", () => ({ runFfmpeg: vi.fn() }));
vi.mock("./creative-harness-renderer", () => ({
  loadFallbackFontRule: async () => "",
}));
vi.mock("./talking-video-edit", () => ({ videoMusicMix: () => [] }));
vi.mock("./video-review", () => ({ verifyVideoMaster: async () => undefined }));

const scene: LaunchScene = {
  id: "s0",
  kind: "html",
  durationSec: 1,
  html: "<b>Hello</b>",
};

type Answer =
  | { continued: true }
  | { aborted: true }
  | { status: number; headers?: Record<string, string>; body: unknown };

/** A browser whose one page records how each request it makes is answered. */
function fakeBrowser() {
  let handler: ((request: unknown) => void) | undefined;
  let intercepting = false;
  const ask = (url: string): Answer => {
    let answer: Answer | undefined;
    handler?.({
      url: () => url,
      continue: () => {
        answer = { continued: true };
      },
      abort: () => {
        answer = { aborted: true };
      },
      respond: (response: Extract<Answer, { status: number }>) => {
        answer = response;
      },
    });
    // What Chromium does with a request nobody intercepts: it goes out.
    return answer ?? { continued: true };
  };
  const page = {
    setRequestInterception: async (on: boolean) => {
      intercepting = on;
    },
    on: (_: "request", listener: (request: unknown) => void) => {
      handler = listener;
    },
    setViewport: async () => undefined,
    goto: async () => undefined,
    evaluate: async () => true,
    screenshot: async () => new Uint8Array([1]),
  };
  const browser = {
    createBrowserContext: async () => ({
      newPage: async () => page,
      close: async () => undefined,
    }),
  } as unknown as Browser;
  return { browser, ask, intercepting: () => intercepting };
}

beforeEach(() => {
  vi.mocked(runFfmpeg).mockReset();
});

describe("a launch scene's page", () => {
  it("reaches nothing but its own document, the film's assets and inline data", async () => {
    const { browser, ask, intercepting } = fakeBrowser();
    vi.mocked(runFfmpeg).mockRejectedValue(new Error("stop after opening"));
    await expect(
      renderLaunchPart(browser, scene, 24, {
        "logo.png": new Uint8Array([9]),
      }),
    ).rejects.toThrow("stop after opening");
    expect(intercepting()).toBe(true);

    const document = ask("http://launch-film.invalid/scene.html");
    expect(document).toMatchObject({
      status: 200,
      headers: { "content-security-policy": LAUNCH_SCENE_CSP },
    });
    expect(ask("http://launch-film.invalid/logo.png")).toMatchObject({
      status: 200,
      body: Buffer.from([9]),
    });
    expect(ask("data:image/png;base64,AAAA")).toEqual({ continued: true });
    for (const url of [
      "https://example.com/pixel.png",
      "http://169.254.169.254/latest/meta-data/",
      "http://127.0.0.1:3001/v1/users/me",
      "http://launch-film.invalid/not-an-asset.png",
      "http://launch-film.invalid/constructor",
      "file:///etc/passwd",
      "blob:http://launch-film.invalid/1",
    ])
      expect(ask(url), url).toEqual({ aborted: true });
  });

  it("is served under a policy that also closes what interception does not see", () => {
    const policy = Object.fromEntries(
      LAUNCH_SCENE_CSP.split("; ").map((directive) => {
        const [name, ...values] = directive.split(" ");
        return [name, values.join(" ")];
      }),
    );
    expect(policy).toMatchObject({
      "default-src": "'none'",
      "connect-src": "'none'",
      webrtc: "'block'",
      "base-uri": "'none'",
      "form-action": "'none'",
      "font-src": "data:",
    });
    // No directive lets a scene load from another origin.
    expect(LAUNCH_SCENE_CSP).not.toMatch(/https?:|\*/);
    expect(policy.sandbox).not.toContain("allow-popups");
    expect(policy.sandbox).not.toContain("allow-top-navigation");
  });
});

describe("renderLaunchPart", () => {
  it("refuses a part too large to cut before it is read into memory", async () => {
    const { browser } = fakeBrowser();
    vi.mocked(runFfmpeg).mockImplementation(async (args, options) => {
      const file = join(options.cwd, args.at(-1)!);
      await writeFile(file, "");
      await truncate(file, LAUNCH_MAX_PART_BYTES + 1);
    });
    await expect(renderLaunchPart(browser, scene, 24, {})).rejects.toThrow(
      "its rendered part is 101 MB",
    );
  });

  it("passes on what stopped the frames", async () => {
    const { browser } = fakeBrowser();
    vi.mocked(runFfmpeg).mockImplementation(async (_, options) => {
      for await (const _frame of options.stdin!)
        throw new Error("ffmpeg exited with 1: Invalid data found");
    });
    await expect(renderLaunchPart(browser, scene, 24, {})).rejects.toThrow(
      "Invalid data found",
    );
  });
});

describe("assembleLaunchFilm", () => {
  const scenes: LaunchScene[] = [0, 1, 2].map((index) => ({
    ...scene,
    id: `s${index}`,
    html: `<b>${index}</b>`,
  }));
  const cut = (parts: Parameters<typeof assembleLaunchFilm>[0]["parts"]) =>
    assembleLaunchFilm({
      scenes,
      seconds: 3,
      parts,
      takes: {},
      voice: new Uint8Array([1]),
      music: null,
      timeoutMs: 60_000,
    });

  it("reads its parts one at a time, each only when the cut reaches it", async () => {
    const held: number[] = [];
    let open = 0;
    const read = vi.fn(async (_name: string) => {
      open += 1;
      held.push(open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return new Uint8Array([7]);
    });
    vi.mocked(runFfmpeg).mockRejectedValue(new Error("stop at the join"));
    await expect(cut(read)).rejects.toThrow("stop at the join");
    expect(read.mock.calls.map((call) => call[0])).toEqual(
      scenes.map((each) => launchPartName(each, 24)),
    );
    expect(held).toEqual([1, 1, 1]);
  });

  it("fails on a part the store no longer has", async () => {
    await expect(cut(async () => null)).rejects.toThrow(
      "Scene s0 was not rendered",
    );
  });

  it("gives ffmpeg only what is left of the cut's time limit", async () => {
    vi.mocked(runFfmpeg).mockRejectedValue(new Error("stop at the join"));
    await expect(cut(async () => new Uint8Array([7]))).rejects.toThrow();
    const { timeoutMs } = vi.mocked(runFfmpeg).mock.calls[0]![1];
    expect(timeoutMs).toBeLessThanOrEqual(60_000);
    expect(timeoutMs).toBeGreaterThan(50_000);
  });
});
