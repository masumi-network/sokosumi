# CMO.XYZ website

Landing page for **CMO.XYZ**, the AI CMO. The agent is named Cuso. See
`PROJECT.md` for what he does and how to talk about him.

Deployed by the Vercel project `cmo-website` to https://www.cmo.xyz from
`apps/cmo-website` in this monorepo. Agent rules: `AGENTS.md`.

## Run it

No install and no build step. Vercel serves `public/` and the functions in `api/`. Serve it:

```bash
python3 -m http.server 8000 --directory public
# then open http://localhost:8000
```

## Files

Site files live in `public/`; `api/`, `legal/` and `scripts/` sit beside it and
are not served.

- `index.html`: the page.
- `home.css`: styles every page loads. Colors, fonts and sizes are tokens in
  `:root`; dark mode overrides them under `[data-theme="dark"]`.
- `home.js`: the page's behavior, including the Cuso animations and the footer
  theme toggle.
- `assets/cuso/`: Cuso's poses, share cards and animations (`anim/`).
- `assets/`: also the logos (`assets/logo/`) and icons.
  `fonts/inter-variable.woff2` is not loaded by the site; keep it as the source
  for the MCP UI font subset (`packages/mcp-ui/src/shell/fonts/README.md`).
  The logos and `icon.svg` are copied unchanged from the
  [Masumi Family Brand Guide](https://github.com/masumi-network/Masumi-Family-Brand-Guide)
  (`logos/cmo-xyz/`); use each only on its approved background.

## Look

White and black with one accent (`#FF51FF`) and thin 1px lines. Headings are
Dela Gothic One, body text is Inter, both loaded from Google Fonts by
`home.css`.

The footer toggle cycles System, Light and Dark; Light and Dark are saved in
`localStorage`, System follows the visitor's setting live.

## Waitlist

Primary CTAs join the early-access waitlist (`POST /api/waitlist` in `api/waitlist.js`); the navbar `Log in` button is hidden while https://app.cmo.xyz/login itself stays untouched.

## Keeping the copy true

Founder Town uses five fictional businesses. Each feed shows a selection of
posts. The monthly post counts in `public/town/report.js` reflect Starter,
Growth and Scale. Update those counts alongside the pricing page when plans
change. Views and engagements are illustrative.

The homepage keeps the platform grid as a fallback. The town loads its artwork
and the sample captions in `public/town/campaigns.json` first. Opening an
example loads the relevant images or short videos.

With analytics enabled, look for `cuso_town_click` in GA4 or the Tag Manager
data layer. Filter by `town_action` (for example `shop`, `shortcut`, `channel`,
`metric` or `breakdown`), `business`, `channel` and, for chart interactions,
`metric`. The event excludes form fields and comments. Hovering emits no
clicks. Clicks while analytics is off are discarded.

## Legal pages and cookie choices

The Markdown in `legal/` is the source for `/terms`, `/privacy`, `/imprint`
and `/dpa`. All company details come from `legal/company.json`; change them
there rather than editing generated HTML. The DPA is incorporated into the
Terms for customer-directed processing. The site remains static.

```bash
python3 scripts/render-legal.py
python3 scripts/render-legal.py --check
pnpm --filter cmo-website test
```

The EU representative is listed by name and email. VAT information is
omitted because Sumico has no VAT ID. Before publication, require the
rendered pages in `public/` and company facts to pass:

```bash
python3 scripts/render-legal.py --check --release-check
```

`cookie-consent.js` asks `/api/geo` (`api/geo.js`, Vercel's
`x-vercel-ip-country` header) whether the visitor needs to consent. In the
EU/EEA, UK and Switzerland, or when the country is unknown, Google Analytics
waits for an explicit choice in a small banner. Elsewhere it loads by default.
Global Privacy Control or an opt-out turns it off everywhere, and an opt-out
does not expire. "Your Privacy Choices" in the footer reopens the choice. Legal pages do not load analytics.
Consent is stored separately for each browser origin for 180 days.
