# Content Studio

Content Studio lets a signed-in user open `/studio` and generate images. With no project in the URL it shows the workspace image studio (curated styles). A `?projectId=` that names a visible project opens that project's gallery.

## Sub-features

- `studio-composer-options`: **Options** popover in the composer (region **New images**). **Creative direction** defaults to **Automatic**; **Ad placements**, **Frame**, **Resolution**, **Format**, and **Copies** live inside it. Studio chooses the model automatically (there is no manual model picker).
- `studio-open` loads `/studio` while authenticated.
- `studio-workspace` shows the image studio with no `?projectId=` — heading **Create your first ad**, the floating ad preview canvas, the prompt composer with an **Ad templates** menu, **Choose what to make**, and a scope button (`data-testid="studio-no-project"`). That button is **Select project** when the workspace has projects, and **Start from a website** when it has none. When the catalog includes video models, the composer also shows **Image** / **Video**. Neither label is the headings **Pick a project** / **Choose a project**.
- `studio-project-picker` is the same **Select project** control when `?projectId=` is present but Core returns 404 for that id (still `data-testid="studio-no-project"`). The `pickUnavailable` sentence is the selector's reason when **Select project** is used, not copy painted on the page. `ProjectScopeGuard` often then clears the unknown id and lands on `studio-workspace`. Invalid UUIDs error (422) rather than picker.
- `studio-gated` is covered by the shared app auth gate (anonymous users bounce to sign-in).

## How to get to it (user POV)

- Choose **Content Studio** in the desktop sidebar **Marketing** group (after the **Records** group, before **TikTok Studio**; on phones in **Menu**).
- Open `/studio` directly. A project-scoped URL is `/studio?projectId=…`.

## Driving it with drive.mjs (recorded)

- `node .cursor/skills/verify-sokosumi/bin/drive.mjs studio-composer` signs in, opens `/studio`, types a brief into **Describe the ad you want to create…**, opens **Options** (region **New images**) and checks **Automatic** creative direction is `aria-pressed=true`, then opens **Choose what to make** (dialog **What do you want to make first?**). It never presses **Generate**.
- Proof: screenshots `03-composer-options-open.png` (Automatic ticked, placements/frame/resolution/copies listed) and `04-choose-what-to-make-open.png` (nine choices), plus `video.webm`.

## Driving it with agent-browser

Preconditions:

- Signed in (see [Sign in](./sign-in.md)).
- `verify-sokosumi doctor` ok.

- **Open studio.** Run `agent-browser open $WEB_URL/studio` then `agent-browser wait --load networkidle` and `agent-browser snapshot -i`. URL stays `/studio` (not `/signin`).
- **Workspace studio.** With no `projectId`, snapshot shows **Create your first ad**, **Choose what to make**, and the **Describe the ad you want to create…** textbox with an **Ad templates** button. The scope button is **Start from a website** when the workspace has no projects, and **Select project** when it has some. The shell `h1` **Content Studio** is `sr-only` (breadcrumb / tab title still say it). That is success. Do not require the headings **Pick a project** / **Choose a project** on this URL. Do not require generating an image or opening a real `projectId`.
- **Explore the canvas.** Drag previews diagonally. The composer stays in place. Click **Choose what to make**, confirm the nine choices, and choose one to fill the brief. Use **Other** to return to the existing brief.
- **Proof.** `mkdir -p .cursor/verify-sokosumi-artifacts/studio` then screenshot + snapshot.

## Gotchas

- On the fast-path local stack the gallery backdrop shows broken image tiles: sample ad images are not served locally. Not a bug.

- The shell `h1` / tab title **Content Studio** is not a visible product headline; the visible empty-state heading is **Create your first ad**.
- Bare `/studio` shows the scope button (`studio-no-project`): **Start from a website** with no projects, **Select project** when the workspace has projects. That is not the headings **Pick a project** / **Choose a project**. Opening `/studio?projectId=<unknown-uuid>` may flash that same control, then `ProjectScopeGuard` `router.replace`s to `/studio`. A non-UUID `projectId` hits Core 422 and the Web error UI (**Try again**) before the guard rewrites. **TikTok Studio** is the next Marketing row.
- Eve image-studio (`/eve/image-studio/…`) needs Node 26. A red Next.js issues badge from a dummy/local eve process is an environment gap, not proof the route is missing.
- **Image** / **Video** shows only when the catalog has video models. Landing proof stays on the image empty state. Generating an image or a video is out of scope.
