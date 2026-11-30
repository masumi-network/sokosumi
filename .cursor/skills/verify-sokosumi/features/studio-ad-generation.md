# Studio ad generation

Turning a brief into ads in a project. Studio picks the model automatically — photos, ads, and product scenes route to Gemini Pro (with Ideogram v3 lettering an approved headline when enabled), text-heavy images to Ideogram v3, logos/icons/diagrams to Recraft V4.1 Text-to-Vector, and video to MiniMax H3 Max.

## Sub-features

- `ad-generate`: **Generate** in the composer starts jobs; the credits summary button reads **N image(s) · N credits** (or **Gemini Pro: N + Ideogram v3: N = N credits** when two-step lettering is on) and opens **Credits for this batch**.
- `ad-generate-options`: **Options** popover sets **Creative direction** (**Automatic** default), **Ad placements**, **Frame**, **Resolution**, **Format**, and **Copies**.
- `ad-gallery`: finished ads appear in the project gallery (**Ad gallery**), with **Group by product**.

## How to get to it (user POV)

- **Content Studio** in the Marketing sidebar, then **Select project** (or open `/studio?projectId=<uuid>`), write a brief, press **Generate** (or Ctrl/⌘ + Enter).

## Driving it with drive.mjs

- Before generating, prove the composer controls with `drive.mjs studio-composer`: the **Options** popover (**Automatic** default) and **Choose what to make** dialog are the observable state.
- A real generation spends credits and calls fal. Only run it on an instance with real provider keys and a funded test workspace, and say so in the proof. Capture: the composer before **Generate**, the pending tile, the finished ad, and a reload showing it is still there.

## Gotchas

- The fast-path local stack has no provider keys and no projects: generation is out of scope there. Report "not run: no provider keys" instead of faking it.
- Recraft V3 accepts at most 1,000 prompt characters; Studio trims brand text first and keeps the user's brief.
