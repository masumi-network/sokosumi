import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserContext, Page } from "puppeteer-core";

import { encodeFrames } from "@/lib/ffmpeg";
import { withBrowser } from "@/lib/site-capture";
import { type CapturedSite, captureSite } from "./capture";
import { UI_SHOTS_TOO_LONG, UiShotsError } from "./errors";
import ENGINE from "./kit/engine.js?raw";
import RUN from "./kit/run.js?raw";
import STAGE from "./kit/stage.html?raw";
import {
  frameTimes,
  planUiShots,
  projectScript,
  scriptJson,
  UI_SHOTS_FPS,
  type UiShotsPlan,
  type UiShotsSpec,
} from "./presets";

const STAGE_LOAD_TIMEOUT_MS = 30_000;

/**
 * The kit's stage with everything inline: the captured CSS, the pages as
 * `window.CAPTURE`, the engine, the project script and the runner. One
 * pass, so captured text can never fill a placeholder of its own.
 */
export function stageHtml(site: CapturedSite, project: string): string {
  const capture = {
    root: { html_class: site.htmlClass },
    ...Object.fromEntries(site.pages.map((page) => [page.name, page.html])),
  };
  const script = (source: string) =>
    `<script>${source.replace(/<\/script/gi, "<\\/script")}</script>`;
  const parts: Record<string, string> = {
    CSS: `<style>${site.css.replace(/<\/style/gi, "<\\/style")}</style>`,
    DATA: script(`window.CAPTURE = ${scriptJson(capture)};`),
    SCRIPTS: [ENGINE, project, RUN].map(script).join("\n"),
  };
  return STAGE.replace(
    /<!--UI_SHOTS_(CSS|DATA|SCRIPTS)-->/g,
    (_, part: string) => parts[part]!,
  );
}

/**
 * Loads the stage in a page that may fetch nothing: every request but a
 * `data:` one is aborted, so the captured page cannot reach anything.
 */
export async function openStage(
  context: BrowserContext,
  html: string,
  frame: { width: number; height: number },
): Promise<Page> {
  const page = await context.newPage();
  await page.setViewport({ ...frame, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.url().startsWith("data:"))
      void request.continue().catch(() => undefined);
    else void request.abort("blockedbyclient").catch(() => undefined);
  });
  await page.setContent(html, {
    waitUntil: "load",
    timeout: STAGE_LOAD_TIMEOUT_MS,
  });
  await page.evaluate("document.fonts.ready.then(() => true)");
  const length = await page.evaluate(
    "typeof window.reelLength === 'number' ? window.reelLength : null",
  );
  if (typeof length !== "number")
    throw new UiShotsError("failed", "The UI shots stage did not start.");
  return page;
}

/** Each frame of the reel as a PNG, drawn at its time by the kit. */
export async function* reelFrames(
  stage: Page,
  plan: UiShotsPlan,
  checkTime: () => void,
): AsyncGenerator<Uint8Array> {
  for (const time of frameTimes(plan)) {
    checkTime();
    await stage.evaluate(`window.frameAt(${time})`);
    yield await stage.screenshot({ type: "png" });
  }
}

async function renderStills(
  stage: Page,
  plan: UiShotsPlan,
  checkTime: () => void,
): Promise<Uint8Array[]> {
  const stills: Uint8Array[] = [];
  for (let number = 1; number <= plan.stills.length; number++) {
    checkTime();
    await stage.evaluate(`window.stillAt(${number})`);
    stills.push(await stage.screenshot({ type: "png" }));
  }
  return stills;
}

export interface MadeUiShots {
  video: Uint8Array;
  stills: Uint8Array[];
  seconds: number;
  width: number;
  height: number;
}

/**
 * Captures the pages, renders the reel and stills and encodes the mp4,
 * within `budgetMs`. Past it the browser is closed and this rejects with
 * the too-long refusal; nothing it made is kept.
 */
export async function makeUiShots(input: {
  urls: readonly string[];
  spec: UiShotsSpec;
  evalLane: boolean;
  budgetMs: number;
}): Promise<MadeUiShots> {
  const deadline = Date.now() + input.budgetMs;
  const tooLong = () => new UiShotsError("too_long", UI_SHOTS_TOO_LONG);
  const checkTime = () => {
    if (Date.now() > deadline) throw tooLong();
  };
  let closeBrowser: (() => Promise<void>) | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = () =>
    withBrowser(async (browser) => {
      closeBrowser = () => browser.close();
      const context = await browser.createBrowserContext();
      const dir = await mkdtemp(path.join(tmpdir(), "ui-shots-"));
      try {
        const site = await captureSite(context, input.urls, input.spec.focus, {
          evalLane: input.evalLane,
          checkTime,
        });
        const plan = planUiShots(input.spec, site.pages);
        const stage = await openStage(
          context,
          stageHtml(site, projectScript(plan, site.pages, input.spec.endCard)),
          plan.frame,
        );
        const out = path.join(dir, "ui-shots.mp4");
        await encodeFrames(reelFrames(stage, plan, checkTime), {
          fps: UI_SHOTS_FPS,
          out,
          timeoutMs: Math.max(1, deadline - Date.now()),
        });
        const stills = await renderStills(stage, plan, checkTime);
        checkTime();
        return {
          video: new Uint8Array(await readFile(out)),
          stills,
          seconds: plan.seconds,
          ...plan.frame,
        };
      } finally {
        await context.close().catch(() => undefined);
        await rm(dir, { recursive: true, force: true });
      }
    });
  try {
    return await Promise.race([
      work().catch((error: unknown) => {
        throw timedOut || Date.now() > deadline ? tooLong() : error;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          void closeBrowser?.().catch(() => undefined);
          reject(tooLong());
        }, input.budgetMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
