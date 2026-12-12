# How CMO makes feed images

A slide with a number should cost zero image credits. Core can set the type and draw the scale. Spend generation credits on the part that needs a camera or an illustrator.

## Audit at 3656daa78b

- The 100 post formats vary the writing across X, LinkedIn, Instagram and Facebook. They do little to vary the picture. The month writer chooses a purpose, a print and a medium. It discards the purpose after reference selection. Neighbour checks vary the print and medium, but a cached brand description can still ask for a flat illustration over a photographic brief.
- The layout picker reduces the reference to a grey block map. This avoids copying vintage lettering and paper. The older path uses print traits. Both still ask a model to spell a headline, place a logo and sometimes reproduce product details. Data and comparisons qualify for infographic references. A six-word headline cannot reliably encode the labels, units and geometry of a chart. Unstyled carousels and quote cards also permit drawn words.
- Each successful alternative goes through a vision check. A judge ranks multiple passes. Core can add the real logo to a plain corner, but cannot repair incorrect lettering with a logo. New styled stills no longer paste browser frames over artwork. The Studio headline mask selects an inpainting band, which still needs a model to letter it. The SVG rasterizer converts pixels without measuring text.
- The pictures service lists Studio jobs and their verdicts. The picture-style service caches composition per reference and look per DESIGN.md. The meme composer already separates scene and type. Chat checks ownership, references and the most expensive retry before starting a job. Chat retains its explicit meme and style contracts. Changing those silently would invalidate job polling and credit estimates.

## Cost per delivered slide

The [catalog overrides](../apps/core/src/lib/image-studio/catalog-overrides.ts) list Muse at $0.01 and Seedream 5 Pro at $0.0675. Studio [rounds each image up](../packages/utils/src/image-credits.ts) to whole credits. These are code-based estimates for successful, billed jobs.

| Path                    | Generation cost | Image credits | Additional vision work                      |
| ----------------------- | --------------: | ------------: | ------------------------------------------- |
| Three Muse alternatives |         $0.0300 |             3 | Up to three checks and one ranking          |
| No pass, then Seedream  |         $0.0975 |            10 | Up to four checks, no ranking               |
| Editorial photo or meme |         $0.0100 |             1 | Local composition, up to two scene attempts |
| Coded card or slide     |              $0 |             0 | None                                        |

Use reported Gateway costs for checks and ranking. Both use DeepSeek V4.1 Flash with a fallback estimate of ($0.30 × input tokens + $1.20 × output tokens) / 1,000,000 across calls. Add uncached look and layout analysis separately. At remake fraction r the full picker averages 3 + 7r image credits plus that variable usage. For example, ten coded slides, ten single photos and ten successful first-round picks cost 40 image credits versus 90 for thirty first-round picks. This excludes writing, storage and compute. It is a scenario, not measured production savings.

## Design

Assign a stable visual rhythm by network and calendar order before writing. Keep named product references, videos and humor on their existing paths. Preserve the selected print for template work and owner-directed remakes. Store the treatment with the post so a sync can resume without guessing what an old job meant.

Use only the headline, slide headlines and complete structured lines from the post as copy. Never print art direction. Draw bars only for comparable values with a common unit and a zero baseline. If the copy lacks structure, use a headline card. Render in order and reuse the normal Drive, attachment and scheduling path. Successful cards create no Studio jobs or alternatives. If rendering, saving or attaching fails, Core records a failed attempt without calling a provider. Three failed attempts for the same visual and slide return the post to the writer. A revised visual starts fresh.

For people, request an anonymous worker mid-task in natural light, with room below for type. This generates illustrative photography. It cannot establish who a founder is or document a real event. Keep the headline and logo out of the scene request. Fit type within separate measured regions and use the brand's surface, palette, available fonts and logo. A font name in DESIGN.md does not supply the font file. Use bundled Inter as the fallback. Deterministic lettering preserves supplied text, including mistakes in the source. Review the copy and check samples for text artifacts in the generated scene.
