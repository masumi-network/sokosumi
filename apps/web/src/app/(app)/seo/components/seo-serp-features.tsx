"use client";

import {
  useSeoResultFormatter,
  useSeoResultTranslations,
} from "@/i18n/use-seo-result-translations";
import { cn } from "@/lib/utils";
import { SeoDate } from "./seo-date";
import type { SeoSerpMarker } from "./seo-serp-features-model";

/** A mark that names the reader's own page: the one that matters in a row of marks. */
const OWN = "text-foreground font-medium";
/** Cited sites a row names before "+N more": the table keeps one short row per check. */
const SHOWN_SOURCES = 3;

/**
 * What the search results showed on each paid check of a keyword, newest first: AI Overview, featured snippet,
 * People also ask and other features. A read that was not asked for an AI Overview says so.
 */
export function SeoSerpFeatures({ marks }: { marks: SeoSerpMarker[] }) {
  const t = useSeoResultTranslations("App.Seo.keywords.serp");
  const tDevice = useSeoResultTranslations("App.Seo.analysis");
  const format = useSeoResultFormatter();
  const devices = new Set(marks.map((mark) => mark.device)).size > 1;
  return (
    <section lang="en" className="min-w-0 space-y-1">
      <h4 className="text-sm font-semibold">{t("title")}</h4>
      <p className="text-muted-foreground text-xs">
        {t("note")} {t("aiNote")}
      </p>
      <div
        role="region"
        aria-label={t("title")}
        tabIndex={0}
        className="scroll-edge-x scroll-edge-y focus-visible:ring-ring max-h-64 overflow-auto rounded-sm outline-none focus-visible:ring-2"
      >
        <table className="w-full text-xs">
          <thead className="text-muted-foreground text-left">
            <tr>
              <th scope="col" className="py-1 pe-3 font-normal">
                {t("check")}
              </th>
              <th scope="col" className="py-1 pe-3 font-normal">
                {t("aiOverview")}
              </th>
              <th scope="col" className="py-1 pe-3 font-normal">
                {t("featured")}
              </th>
              <th scope="col" className="py-1 pe-3 font-normal">
                {t("peopleAlsoAsk")}
              </th>
              <th scope="col" className="py-1 font-normal">
                {t("features")}
              </th>
            </tr>
          </thead>
          <tbody className="text-muted-foreground">
            {marks.map((mark) => (
              <tr
                // Two checks can share a time; a check reads each device once.
                key={`${mark.observationId}:${mark.device}`}
                className="border-t align-top"
              >
                <th scope="row" className="py-1 pe-3 text-left font-normal">
                  <SeoDate report day value={mark.date} />
                  {devices ? ` · ${tDevice(mark.device)}` : null}
                </th>
                {mark.suspect ? (
                  <td colSpan={4} className="py-1">
                    {t("suspect")}
                  </td>
                ) : (
                  <>
                    <td
                      className={cn(
                        "py-1 pe-3",
                        mark.aiOverview === "cited" && OWN,
                      )}
                    >
                      {t(`ai.${mark.aiOverview}`)}
                      {mark.aiSources.length ? (
                        // Phone rows stay one line: the sources show from the sm breakpoint up.
                        <span className="text-muted-foreground block font-normal max-sm:hidden">
                          {t("aiSources")}:{" "}
                          {mark.aiSources
                            .slice(0, SHOWN_SOURCES)
                            .map((source, index) => (
                              <span key={source.domain}>
                                {index ? ", " : null}
                                {source.own ? (
                                  <span className={OWN}>
                                    {t("ownSource", { domain: source.domain })}
                                  </span>
                                ) : (
                                  source.domain
                                )}
                              </span>
                            ))}
                          {mark.aiSources.length > SHOWN_SOURCES
                            ? ` ${t("moreSources", { count: mark.aiSources.length - SHOWN_SOURCES })}`
                            : null}
                        </span>
                      ) : null}
                    </td>
                    <td
                      className={cn(
                        "py-1 pe-3",
                        mark.featured === "owned" && OWN,
                      )}
                    >
                      {t(`snippet.${mark.featured}`)}
                    </td>
                    <td
                      className={cn(
                        "py-1 pe-3",
                        mark.peopleAlsoAsk === "owned" && OWN,
                      )}
                    >
                      {t(`paa.${mark.peopleAlsoAsk}`)}
                    </td>
                    <td className="py-1">
                      {mark.features.length || mark.otherFeatures
                        ? format.list([
                            ...mark.features.map((type) =>
                              t(`feature.${type}`),
                            ),
                            ...(mark.otherFeatures
                              ? [
                                  t("otherFeatures", {
                                    count: mark.otherFeatures,
                                  }),
                                ]
                              : []),
                          ])
                        : t("noFeatures")}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
