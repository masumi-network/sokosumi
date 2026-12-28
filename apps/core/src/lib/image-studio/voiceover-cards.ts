import { isNeutral, normalizeHex } from "@sokosumi/utils";
import { CAPTION_FONT_FAMILY } from "@/lib/ffmpeg";
import { withBrowser } from "@/lib/site-capture";
import { embeddedInterFontRules } from "./creative-harness-renderer";
import { relativeLuminance, studioRgbColors } from "./palette";
import { CARD_PAGE_NAME_SHIM, fallbackFontRule, fitCard } from "./video-cards";
import { MIN_VIDEO_TYPE_SIZE, VIDEO_LAYOUTS } from "./video-layout";

export const HOOK_VARIANTS = ["orbital", "sheet", "split", "monolith"] as const;
export type HookVariant = (typeof HOOK_VARIANTS)[number];
const HOOK_VARIANT_SET = new Set<string>(HOOK_VARIANTS);

export interface VoiceoverCard {
  kind:
    | "hook"
    | "stat"
    | "compare"
    | "step"
    | "point"
    | "product"
    | "photo"
    | "end";
  title: string;
  detail: string;
  kicker: string;
  variant?: HookVariant;
  image?: Uint8Array;
  dark?: boolean;
}

/** Keep the hue when lifting a dark brand colour for type on charcoal. */
export function voiceoverAccent(colors: readonly string[]): string {
  const hex = colors
    .map(normalizeHex)
    .find((color) => color && !isNeutral(color));
  if (!hex) return "#ffe600";
  if (relativeLuminance(hex) > 0.4) return hex;
  const { r, g, b } = studioRgbColors([hex])[0]!;
  const peak = Math.max(r, g, b);
  for (let white = 0; white < 255; white += 16) {
    const channels = [r, g, b].map((channel) =>
      Math.round(white + ((255 - white) * channel) / peak)
        .toString(16)
        .padStart(2, "0"),
    );
    const lifted = "#" + channels.join("");
    if (relativeLuminance(lifted) > 0.4) return lifted;
  }
  return "#ffffff";
}

const { frame, safe, text } = VIDEO_LAYOUTS["9:16"];
const inset = 42;
const bottom = safe.bottom - 2 * text.caption - 76;
const minScale = 0.15;
const pointLayouts = ["focus", "paper", "column"];

function layout(accent: string, font: string): string {
  const contours = Array.from(
    { length: 25 },
    (_, i) =>
      `<path d="M-40 ${120 + i * 12} C 340 ${440 + i * 15} 625 ${260 - i * 7} 1150 ${326 + i * 16}"/>`,
  ).join("");
  const size = (px: number) =>
    `max(${MIN_VIDEO_TYPE_SIZE}px,calc(var(--s) * ${px}px))`;
  return `<!doctype html><html><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<style>
${font}
*{box-sizing:border-box}
body{--accent:${accent};margin:0;background:#0b0d12;color:#fafbff;overflow:hidden;font:900 60px/1.05 "${CAPTION_FONT_FAMILY}",sans-serif}
body::before,body::after{content:"";position:absolute;inset:0;pointer-events:none}
body::before{background:radial-gradient(ellipse 75% 45% at 93% 0%,${accent}47,transparent),radial-gradient(ellipse 96% 40% at 0 95%,${accent}2c,transparent),linear-gradient(126deg,#171a22,transparent 58%)}
body::after{background:linear-gradient(#ffffff0a 1px,transparent 1px),linear-gradient(90deg,#ffffff0a 1px,transparent 1px);background-size:84px 84px;background-position:24px 14px;mask-image:linear-gradient(black,transparent 55%,black)}
svg{position:absolute;bottom:0;width:100%;fill:none;stroke:var(--accent);stroke-width:2;opacity:.26}
body:has(.product) svg{transform:scaleX(-1)}
body:has(.stat) svg{transform:translateY(-60px) scaleY(1.25)}
body:has(.point,.step,.compare,.hook,.end) svg{display:none}
.safe{position:absolute;z-index:1;left:${safe.left + inset}px;right:${frame.width - safe.right + inset}px;top:${safe.top + inset}px;height:${bottom - safe.top - inset}px;display:grid;align-items:center}
.card{--s:1;display:flex;flex-direction:column;align-items:flex-start;gap:max(16px,calc(32px * var(--s)));width:100%;min-width:0}
p{margin:0;max-width:100%;letter-spacing:-.012em;text-wrap:balance;line-height:1.06;overflow-wrap:normal;padding:.045em .04em}
p:empty,.frame:not(:has(img[src])){display:none}
.card.break-words p{overflow-wrap:anywhere;white-space:normal}
.kicker{color:var(--accent);font:700 40px/1.1 "Inter","${CAPTION_FONT_FAMILY}",sans-serif;text-transform:uppercase;letter-spacing:.06em;padding:12px 24px;border:2px solid ${accent}55;border-radius:30px;background:${accent}0e}
.title{font-size:${size(126)}}
.detail{font:700 ${size(58)}/1.1 "Inter","${CAPTION_FONT_FAMILY}",sans-serif;color:#d6dae5;letter-spacing:-.025em}
body:has(.orbital)::before{background:radial-gradient(circle at 104% -6%,#0b0d12 0 290px,${accent}aa 292px,${accent}17 493px,#10121a 495px 534px,${accent}65 536px,transparent 603px),radial-gradient(ellipse 82% 44% at 15% 40%,${accent}1f,transparent)}
body:has(.orbital)::after{top:69%;background:repeating-linear-gradient(-26deg,transparent 0 40px,${accent}22 41px,${accent}aa 147px,transparent 149px);mask-image:linear-gradient(transparent,black)}
.orbital .kicker{background:var(--accent);color:#0b0d12}
.orbital .title{font-size:${size(146)};text-shadow:0 8px 26px #08091166}
.orbital .title::after{content:"";display:block;width:184px;height:18px;margin-top:30px;background:linear-gradient(110deg,var(--accent) 0 65%,transparent 65% 71%,var(--accent) 71% 82%,transparent 82% 88%,var(--accent) 88% 98%,transparent 98%)}
body:has(.sheet)::before{background:linear-gradient(142deg,${accent}7a,${accent}1c 36%,transparent 58%)}
body:has(.sheet)::after{top:68%;background:repeating-linear-gradient(-16deg,${accent}22 0 8px,transparent 8px 72px);mask-image:linear-gradient(transparent,black)}
.sheet{padding:44px 38px;background:linear-gradient(135deg,#f6f8fb,#e2e7f0);border-left:16px solid var(--accent);border-radius:16px 68px 16px 16px;box-shadow:0 24px 0 #0c1017,0 30px 0 ${accent}88}
.sheet .kicker{background:#0b0d12;color:var(--accent);border-color:#0b0d12}
.sheet .title{font-size:${size(134)};color:#0b0d12}
.sheet .detail{color:#262b36}
body:has(.split)::before{background:linear-gradient(90deg,${accent}8e 0 6%,transparent 6% 8%,${accent}44 8% 8.5%,transparent 8.5%),linear-gradient(155deg,#1d2230,#0b0d12 58%)}
body:has(.split)::after{top:72%;background:linear-gradient(180deg,transparent,${accent}33);mask-image:linear-gradient(transparent,black)}
.split{padding:42px 36px;background:linear-gradient(160deg,#1a1f2c,#10131b);border:2px solid ${accent}66;border-top:16px solid var(--accent);border-radius:26px;box-shadow:0 26px 60px #0008}
.split .kicker{background:${accent}1a;color:var(--accent);border:2px solid var(--accent)}
.split .title{font-size:${size(132)}}
.split .detail{padding-left:20px;border-left:8px solid var(--accent)}
body:has(.monolith)::before{background:radial-gradient(circle at 50% 34%,#0b0d12 240px,${accent}24 380px,${accent}77 383px,transparent 386px,${accent}44 510px,transparent 513px);mask-image:linear-gradient(black 48%,transparent 58%)}
body:has(.monolith)::after{top:68%;background:repeating-radial-gradient(ellipse 520px 260px at 50% 112%,transparent 0 54px,${accent}44 57px,transparent 60px);mask-image:linear-gradient(transparent,black)}
.monolith{align-items:center;text-align:center;padding:44px 36px;background:linear-gradient(180deg,#171b26,#0e1118);border:3px solid ${accent}88;border-radius:36px;box-shadow:0 26px 64px #0008}
.monolith .kicker{background:var(--accent);color:#0b0d12;border:0}
.monolith .title{font-size:${size(136)}}
.monolith .title::after{content:"";display:block;width:120px;height:10px;margin:26px auto 0;border-radius:999px;background:var(--accent)}
.stat,.end,.photo,.product{align-items:center;text-align:center}
body:has(.stat)::before{height:1018px;background:repeating-radial-gradient(circle at 110% -16%,transparent 0 47px,#131b2026 49px,transparent 50px),linear-gradient(130deg,#ffffff6b,transparent 70%),var(--accent);border-radius:0 0 92px 92px}
body:has(.stat)::after{background:none}
.stat{color:#0a0e14}
.stat .kicker{background:#12161c;color:#fff;border:0}
.stat .title{font-size:${size(282)};white-space:nowrap;font-variant-numeric:tabular-nums;color:inherit;letter-spacing:-.03em}
.stat .detail{font:inherit;font-size:${size(76)};color:inherit}
body:has(.compare)::before{background:linear-gradient(116deg,${accent}95,${accent}20 38%,transparent 38.1% 41%,#ffffff15 41.1%,transparent 60%);height:1020px;mask-image:linear-gradient(black 67%,transparent)}
body:has(.compare)::after{top:71%;background:linear-gradient(116deg,transparent 0 42%,#ffffff26 42.1% 47%,transparent 47.1% 50%,${accent}99 50.1%,transparent);mask-image:linear-gradient(transparent,black)}
.compare .kicker{background:#11141d}
.stat:has(.title:empty) .detail{font-size:${size(114)}}
.compare .title,.compare .detail{width:95%;min-height:2.3em;display:grid;align-items:center;font:inherit;font-size:${size(86)};border-radius:48px 48px 48px 4px;padding:.42em .5em;letter-spacing:-.01em;box-shadow:0 24px 54px #0007}
.compare .title,.compare .detail{background:linear-gradient(125deg,#343944,#14171e);border:3px solid ${accent}88;color:#fafbff}
.compare .title{border-left:14px solid var(--accent)}
.compare .detail{align-self:flex-end;border-radius:48px 4px 48px 48px;border-right:14px solid var(--accent)}
.step .kicker{font:inherit;font-size:${size(184)};line-height:1;letter-spacing:-.025em;border:none;background:var(--accent);color:#12161c;border-radius:36px 36px 36px 4px;padding:.08em .18em;box-shadow:14px -14px 0 #11141a,16px -16px 0 ${accent}80,30px -30px 0 #11141a,32px -32px 0 ${accent}66}
body:has(.step)::before{background:linear-gradient(202deg,${accent}ae,${accent}0e 42%,transparent 60%);clip-path:polygon(0 0,100% 0,100% 42%,85% 42%,85% 29%,68% 29%,68% 16%,51% 16%,51% 4%,0 4%)}
body:has(.step)::after{background:linear-gradient(165deg,transparent 62%,${accent}8e);clip-path:polygon(0 100%,0 93%,23% 93%,23% 85%,46% 85%,46% 77%,69% 77%,69% 69%,100% 69%,100% 100%);mask-image:none}
.step .title{font-size:${size(112)}}
.point .kicker{padding:0;background:none;border:0;border-radius:0}
.point .kicker::before{content:"";display:inline-block;width:30px;height:30px;margin-right:18px;background:var(--accent);border-radius:50%;box-shadow:0 0 36px ${accent}66}
.point .detail{padding-left:26px;border-left:10px solid var(--accent)}
body:has(.focus)::before{background:radial-gradient(circle at 47% 33%,#0b0d12 355px,${accent}24 477px,${accent}a0 480px,transparent 483px,${accent}2e 540px,transparent 543px,${accent}5c 642px,transparent 644px);mask-image:linear-gradient(black 46%,transparent 54%)}
body:has(.focus)::after{top:70%;background:repeating-radial-gradient(ellipse 520px 260px at 46% 113%,transparent 0 57px,${accent}54 60px,transparent 63px);mask-image:linear-gradient(transparent,black)}
.focus{align-items:center;text-align:center}
.focus .title{color:var(--accent)}
.focus .detail{padding:0;border:none}
.focus .kicker{color:#fff}
body:has(.paper)::before{background:linear-gradient(140deg,${accent}8a,${accent}24 33%,transparent 54%)}
body:has(.paper)::after{top:69%;background:repeating-linear-gradient(-18deg,#ffffff14 0 7px,transparent 7px 87px);mask-image:linear-gradient(transparent,black)}
.paper{padding:44px 38px;background:linear-gradient(135deg,#fff,#e3e6ec);border-radius:12px 76px 12px 12px;box-shadow:0 24px 0 #0c1017,0 30px 0 ${accent}88,0 54px 0 #0c1017,0 60px 0 ${accent}44}
.paper .title,.paper .detail,.paper .kicker{color:#0b0d12}
body:has(.column)::before{background:linear-gradient(90deg,${accent}ae 0 7%,transparent 7% 8.5%,${accent}50 8.5% 9%,transparent 9%),linear-gradient(150deg,#272b38,#0b0d12 55%);mask-image:linear-gradient(black 43%,transparent 53%,transparent 68%,black)}
.column .title{font-size:${size(138)}}
.frame{max-width:100%;box-shadow:0 26px 80px #0008;background:#292d39;padding:4px;border-radius:24px}
img{max-width:100%;max-height:calc(390px + 122px * var(--s));display:block;object-fit:contain;border-radius:20px}
.card:has(.detail:not(:empty),.kicker:not(:empty)):not(.end) img{max-height:calc(220px + 292px * var(--s))}
.product .frame{position:relative;padding-top:42px;background:linear-gradient(135deg,#484f5f,#272a35);border:1px solid #ffffff2e}
.product .frame::before{content:"";position:absolute;left:22px;top:15px;width:12px;height:12px;border-radius:50%;background:var(--accent);box-shadow:22px 0 #a1a9b8,44px 0 #7b879e}
.product .frame::after{content:"";position:absolute;left:27%;top:12px;width:46%;height:18px;border-radius:18px;background:#13151e80}
.product img{border-radius:5px 5px 20px 20px}
.photo .title,.product .title{font-size:${size(78)}}
.photo .detail,.product .detail{font-size:${size(46)}}
body:has(.end)::before{background:radial-gradient(ellipse 76% 24% at 47% 34%,transparent 66%,${accent}30 95%,${accent}ab 99%,transparent 100%);mask-image:linear-gradient(black 43%,transparent 54%)}
body:has(.end)::after{top:66%;background:radial-gradient(ellipse 78% 64% at 50% 106%,#0b0d12 65%,${accent}a6 67%,${accent}14 94%,transparent 98%)}
.end .frame{order:-1;max-width:80%;padding:30px 38px;border-radius:42px;background:#fff}
.end .frame:has(.dark){background:#16191f;border:2px solid #ffffff30}
.end img{max-height:180px;border-radius:0}
.end .title{font-size:${size(114)}}
.end .detail{color:#101217;background:var(--accent);border-radius:60px;padding:.36em .66em;font-size:${size(56)}}
</style></head><body>
<svg viewBox="0 0 1080 640">${contours}</svg>
<div class="safe"><div class="card">
<p dir="auto" class="kicker"></p><p dir="auto" class="title"></p>
<div class="frame"><img alt=""></div><p dir="auto" class="detail"></p>
</div></div></body></html>`;
}

/** Up to a minute for a free browser, then the page's own 30 seconds. */
const VOICEOVER_CARDS_BUDGET_MS = 90_000;

/** All beats use one offline page. Text enters the DOM only as text. */
export async function renderVoiceoverCards(
  cards: readonly VoiceoverCard[],
  colors: readonly string[],
): Promise<Uint8Array[]> {
  if (!cards.length) return [];
  const [interFonts, captionFont] = await Promise.all([
    embeddedInterFontRules(),
    fallbackFontRule(),
  ]);
  const html = layout(voiceoverAccent(colors), `${interFonts}${captionFont}`);
  // GPU gradient rounding can vary by one channel value across repaints,
  // invalidating the SHA-256 of a previously reviewed master on retry.
  return withBrowser(
    async (browser) => {
      const page = await browser.newPage();
      const timer = setTimeout(() => {
        void page.close().catch(() => undefined);
      }, 30000);
      try {
        await page.setViewport({ ...frame, deviceScaleFactor: 1 });
        await page.setOfflineMode(true);
        await page.setContent(html);
        await page.evaluate(CARD_PAGE_NAME_SHIM);
        await page.evaluate(async () => {
          await Promise.all(Array.from(document.fonts, (face) => face.load()));
        });
        const pngs: Uint8Array[] = [];
        let point = 0;
        for (const { image, ...card } of cards) {
          await page.evaluate(
            async (beat, source, variant) => {
              const root = document.querySelector<HTMLElement>(".card")!;
              root.className = "card " + beat.kind + " " + variant;
              root.style.removeProperty("--s");
              for (const key of ["kicker", "title", "detail"] as const) {
                root.querySelector("." + key)!.textContent = beat[key];
              }
              const img = document.querySelector("img")!;
              if (source) {
                img.classList.toggle("dark", !!beat.dark);
                img.src = source;
                await img.decode();
              } else img.removeAttribute("src");
              await document.fonts.ready;
            },
            card,
            image
              ? "data:image/png;base64," + Buffer.from(image).toString("base64")
              : null,
            card.kind === "point"
              ? pointLayouts[point++ % pointLayouts.length]
              : card.kind === "hook"
                ? card.variant && HOOK_VARIANT_SET.has(card.variant)
                  ? card.variant
                  : "orbital"
                : "",
          );
          const compare = card.kind === "compare";
          if (!(await page.evaluate(fitCard, minScale, compare))) {
            await page.evaluate(() => {
              const root = document.querySelector<HTMLElement>(".card")!;
              root.style.removeProperty("--s");
              root.classList.add("break-words");
            });
            if (!(await page.evaluate(fitCard, minScale, compare)))
              throw new Error(
                `Voiceover ${card.kind} card exceeds the safe area`,
              );
          }
          pngs.push(
            await page.screenshot({ type: "png", optimizeForSpeed: true }),
          );
        }
        return pngs;
      } finally {
        clearTimeout(timer);
        await page.close().catch(() => undefined);
      }
    },
    // Wait and render together. Settlement treats a wait that runs out
    // (`BrowserBusy`) as capacity and retries the job later.
    {
      softwareRendering: true,
      signal: AbortSignal.timeout(VOICEOVER_CARDS_BUDGET_MS),
    },
  );
}
