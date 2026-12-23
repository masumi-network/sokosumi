import type { ProjectSeoWorkspace } from "@sokosumi/core-client";
import { useSeoResultTranslations } from "@/i18n/use-seo-result-translations";

import { SeoCopyButton } from "./seo-action-copy";

type Breakdown = NonNullable<
  ProjectSeoWorkspace["observations"][number]["checklistBreakdown"]
>;
type Page = NonNullable<Breakdown["research"]>[number];
type Capture = NonNullable<Page["crawlerViews"]>[number];

export function crawlerAdvice({ html, rendered, settled }: Capture) {
  if (!rendered || !html) return "botUnavailable";
  if (!settled) return "botIncomplete";
  if (
    (!html.title && rendered.title) ||
    (!html.h1 && rendered.h1) ||
    (!html.description && rendered.description) ||
    (rendered.words >= 50 && rendered.words > 2 * html.words) ||
    rendered.links > 2 * html.links + 5
  )
    return "botPrerender";
  if (
    html.title !== rendered.title ||
    html.h1 !== rendered.h1 ||
    html.description !== rendered.description
  )
    return "botMismatch";
  return "botReview";
}

const fields = ["title", "description", "h1", "words", "links"] as const;
export function SeoCrawlerComparison({ page }: { page: Page }) {
  const t = useSeoResultTranslations("App.Seo");
  const evidence = {
    page: page.pageUrl,
    captures: page.crawlerViews?.map(({ device, html, rendered, settled }) => ({
      device,
      html,
      rendered: settled ? rendered : null,
      settled,
    })),
  };
  const brief = [
    t("research.codeInstructions"),
    JSON.stringify(evidence, null, 2),
  ].join("\n\n");
  return (
    <section className="space-y-3">
      <h4 className="break-all font-medium">
        <bdi>{page.pageUrl}</bdi>
      </h4>
      {page.crawlerViews?.map((row) => (
        <details key={row.device} className="group border-border border-t pt-2">
          <summary className="cursor-pointer text-sm font-medium">
            {t(`analysis.${row.device}`)} ·{" "}
            {t(`research.${crawlerAdvice(row)}`)}
          </summary>
          <table className="mt-3 w-full table-fixed text-start text-xs leading-relaxed [overflow-wrap:anywhere]">
            <caption className="sr-only">
              {page.pageUrl} · {t(`analysis.${row.device}`)}
            </caption>
            <thead>
              <tr>
                <th className="w-1/4 p-1 text-start" scope="col">
                  {t("research.botField")}
                </th>
                <th className="p-1 text-start" scope="col">
                  {t("research.botHtml")}
                </th>
                <th className="p-1 text-start" scope="col">
                  {t("research.botRendered")}
                </th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field) => (
                <tr key={field} className="border-border border-t align-top">
                  <th
                    className="text-muted-foreground p-1 text-start font-normal"
                    scope="row"
                  >
                    {t(`research.bot_${field}`)}
                  </th>
                  {(["html", "rendered"] as const).map((key) => (
                    <td className="p-1 text-start" key={key}>
                      <bdi>
                        {row[key] === null
                          ? t("research.botNotRead")
                          : row[key][field] === ""
                            ? t("research.botAbsent")
                            : row[key][field]}
                      </bdi>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-muted-foreground mt-2 text-xs">
            {t("research.botScope")}
          </p>
        </details>
      ))}
      <details className="border-border border-t pt-2">
        <summary className="cursor-pointer text-sm font-medium">
          {t("research.codeReview")}
        </summary>
        <p className="text-muted-foreground my-2 text-xs">
          {t("research.codeScope")}
        </p>
        <pre className="bg-muted mb-3 max-h-64 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
          {brief}
        </pre>
        <SeoCopyButton text={brief} label={t("research.codeCopy")} />
      </details>
    </section>
  );
}
