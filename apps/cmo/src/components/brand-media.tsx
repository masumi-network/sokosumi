import type { CmoBrandMedia } from "@sokosumi/core-client";
import { ArrowUpRight } from "lucide-react";
import { AGENT_NAME } from "../lib/agent";
import type { BrandBrain } from "../lib/brand-sections";

type Page = CmoBrandMedia["pages"][number];
type Section = CmoBrandMedia["sections"][number];

interface CapturedPageGroup {
  key: string;
  label: string;
  pageUrl: string;
  desktop?: Page;
  mobile?: Page;
}

/** Pairs desktop and mobile captures of the same page while the site index is still pending. */
function groupedCapturedPages(pages: Page[]): CapturedPageGroup[] {
  const groups = new Map<string, CapturedPageGroup>();
  for (const page of pages) {
    const key = `${page.pageUrl}\0${page.label}`;
    const existing = groups.get(key) ?? {
      key,
      label: page.label,
      pageUrl: page.pageUrl,
    };
    if (page.device === "mobile") {
      existing.mobile ??= page;
    } else {
      existing.desktop ??= page;
    }
    groups.set(key, existing);
  }
  return [...groups.values()];
}

/** How a section of a page is named under its picture. */
const SECTION_NAMES: Record<Section["kind"], string> = {
  hero: "Hero",
  pricing: "Pricing",
  testimonials: "Testimonials",
  customers: "Customer logos",
  faq: "Questions",
  product: "Product",
  features: "Features",
  cta: "Call to action",
  section: "Section",
};

/** How many things research kept from the site, for the fold's count. */
export function siteFinds(media: CmoBrandMedia): number {
  return (
    Object.values(media.logos).filter(Boolean).length +
    (media.site?.pages.length ?? groupedCapturedPages(media.pages).length) +
    media.sections.length +
    media.pictures.length +
    (media.videos?.length ?? 0)
  );
}

/**
 * What research kept from the brand's own site: the pages it read, each
 * page's sections (pricing, testimonials, product shots) and the pictures on
 * them. Cuso makes posts from them; a page opens the site, a picture opens
 * full size.
 */
export function SiteGallery({ media }: { media: CmoBrandMedia }) {
  const pages = groupedCapturedPages(media.pages);
  if (siteFinds(media) === 0) return null;
  const { logo, dark, mark } = media.logos;
  return (
    <div className="bm-gallery">
      {logo || mark ? (
        <section>
          <h3>Your logo</h3>
          <ul className="bm-logos">
            {logo ? (
              <li>
                <img src={logo.url} alt="Your logo" loading="lazy" />
              </li>
            ) : null}
            {dark ? (
              <li className="bm-logo-dark">
                <img
                  src={dark.url}
                  alt="Your logo on a dark background"
                  loading="lazy"
                />
              </li>
            ) : null}
            {mark ? (
              <li className="bm-logo-mark">
                <img src={mark.url} alt="Your mark" loading="lazy" />
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}
      {media.site ? (
        <SitePages site={media.site} />
      ) : pages.length > 0 ? (
        <section>
          <h3>Pages I read</h3>
          <ul className="bm-pages">
            {pages.map((entry) =>
              entry.desktop && entry.mobile ? (
                <li key={entry.key} className="bm-page-pair">
                  <div className="bm-site-shots">
                    <a
                      href={entry.desktop.pageUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <img
                        src={entry.desktop.url}
                        alt={`${entry.label} page`}
                        loading="lazy"
                      />
                    </a>
                    <a
                      href={entry.mobile.pageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="bm-site-phone"
                    >
                      <img
                        src={entry.mobile.url}
                        alt={`${entry.label} page on a phone`}
                        loading="lazy"
                      />
                    </a>
                  </div>
                  <a
                    href={entry.pageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="bm-caption"
                  >
                    {entry.label}
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </a>
                </li>
              ) : (
                <li key={entry.key}>
                  <a
                    href={entry.pageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={
                      entry.mobile && !entry.desktop
                        ? "bm-site-phone"
                        : undefined
                    }
                  >
                    <img
                      src={(entry.desktop ?? entry.mobile)?.url}
                      alt={
                        entry.desktop
                          ? `${entry.label} page`
                          : `${entry.label} page on a phone`
                      }
                      loading="lazy"
                    />
                    <span className="bm-caption">
                      {entry.label}
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </span>
                  </a>
                </li>
              ),
            )}
          </ul>
        </section>
      ) : null}
      {media.sections.length > 0 ? (
        <section>
          <h3>What is on them</h3>
          <ul className="bm-pictures bm-sections">
            {media.sections.map((section) => (
              <li key={section.url}>
                <a href={section.url} target="_blank" rel="noreferrer">
                  <img
                    src={section.url}
                    alt={`${SECTION_NAMES[section.kind]} on the ${section.pageLabel} page: ${section.title}`}
                    loading="lazy"
                  />
                  <span className="bm-caption">
                    {SECTION_NAMES[section.kind]}
                  </span>
                  <span className="bm-about">{section.title}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {media.pictures.length > 0 ? (
        <section>
          <h3>Pictures</h3>
          <ul className="bm-pictures">
            {media.pictures.map((picture) => (
              <li key={picture.url}>
                <a href={picture.url} target="_blank" rel="noreferrer">
                  <img
                    src={picture.url}
                    alt={picture.alt || "A picture from the site"}
                    loading="lazy"
                  />
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {media.videos?.length ? (
        <section>
          <h3>Videos</h3>
          <ul className="bm-pictures bm-videos">
            {media.videos.map((video) => (
              <li key={video.url}>
                {/* Loads nothing until played; without a still, its first frame. */}
                <video
                  controls
                  playsInline
                  preload={video.poster ? "none" : "metadata"}
                  poster={video.poster?.url}
                  aria-label={video.title || "A video from the site"}
                >
                  <source src={video.url} type={video.contentType} />
                </video>
                {video.title ? (
                  <span className="bm-about">{video.title}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <p className="note">
        Saved to your files, under Brand research, for your whole team.{" "}
        {AGENT_NAME} makes your posts from them.
      </p>
    </div>
  );
}

type Site = NonNullable<CmoBrandMedia["site"]>;

/** Every page of the site, one line each; a page opens to its facts and shots. */
function SitePages({ site }: { site: Site }) {
  return (
    <section>
      <h3>Your site, page by page</h3>
      <p className="bm-site-note">
        {site.complete
          ? `I read ${site.pages.length} ${site.pages.length === 1 ? "page" : "pages"}.`
          : `I read ${site.pages.length} ${site.pages.length === 1 ? "page" : "pages"} so far and am reading the rest.`}
      </p>
      <ul className="bm-site">
        {site.pages.map((page) => (
          <li key={page.url}>
            <details>
              <summary>
                <b>{page.title || new URL(page.url).pathname}</b>
                {page.summary ? <span>{page.summary}</span> : null}
              </summary>
              <div className="bm-site-page">
                {page.facts.length > 0 ? (
                  <ul className="bm-site-facts">
                    {page.facts.map((fact) => (
                      <li key={fact}>{fact}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="bm-site-shots">
                  {page.desktop ? (
                    <a href={page.desktop.url} target="_blank" rel="noreferrer">
                      <img
                        src={page.desktop.url}
                        alt={`${page.title || page.url} on a computer`}
                        loading="lazy"
                      />
                    </a>
                  ) : null}
                  {page.phone ? (
                    <a
                      href={page.phone.url}
                      target="_blank"
                      rel="noreferrer"
                      className="bm-site-phone"
                    >
                      <img
                        src={page.phone.url}
                        alt={`${page.title || page.url} on a phone`}
                        loading="lazy"
                      />
                    </a>
                  ) : null}
                </div>
                <a
                  className="bm-caption"
                  href={page.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open the page
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Each competitor with its homepage, so the owner sees the market at a glance. */
export function CompetitorCards({
  brain,
  media,
}: {
  brain: BrandBrain;
  media: CmoBrandMedia;
}) {
  return (
    <ul className="bm-rivals">
      {brain.competitors.map((competitor) => {
        const shot = media.competitors.find(
          (candidate) => candidate.name === competitor.name,
        );
        const body = (
          <>
            {shot ? (
              <img
                src={shot.url}
                alt={`${competitor.name} homepage`}
                loading="lazy"
              />
            ) : (
              <span className="bm-rival-blank" aria-hidden="true">
                {competitor.name.slice(0, 1)}
              </span>
            )}
            <span className="bm-rival-text">
              <b>
                {competitor.name}
                {competitor.url ? (
                  <ArrowUpRight size={14} aria-hidden="true" />
                ) : null}
              </b>
              {competitor.note ? <span>{competitor.note}</span> : null}
            </span>
          </>
        );
        return (
          <li key={competitor.name}>
            {competitor.url ? (
              <a href={competitor.url} target="_blank" rel="noreferrer">
                {body}
              </a>
            ) : (
              <div>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
