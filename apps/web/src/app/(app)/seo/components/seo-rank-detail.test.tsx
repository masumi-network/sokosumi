import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { SeoResultMessagesProvider } from "@/i18n/use-seo-result-translations";
import german from "../../../../../messages/de.json";
import english from "../../../../../messages/en.json";
import { SeoRankDetailRow } from "./seo-rank-detail";

afterEach(cleanup);

it("localizes the rank, source, and observation day while preserving the original query", () => {
  render(
    <NextIntlClientProvider
      locale="de"
      messages={german}
      timeZone="Europe/Berlin"
    >
      <SeoResultMessagesProvider messages={english.App.Seo}>
        <SeoRankDetailRow
          headingId="rank"
          detail={{
            keyword: "鞄 修理",
            country: "JP",
            language: "ja",
            device: "mobile",
            readAt: new Date("2026-11-01T23:30:00Z"),
            result: { kind: "absent", top: 15 },
            searchConsole: { kind: "searchConsole", position: 8.5 },
            aiOverviewCites: false,
            others: [],
          }}
          evidence={[]}
          onShowRankings={vi.fn()}
        />
      </SeoResultMessagesProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByText(german.App.Seo.overview.rank.sources)).toBeVisible();
  expect(screen.getByText("鞄 修理")).toBeVisible();
  expect(
    screen.getByText("Durchschnittliche Position in der Search Console: 8,5"),
  ).toBeVisible();
  expect(
    screen.getByText("Google · Japan · Japanisch", { exact: false }),
  ).toHaveTextContent("02.11.2026");
  expect(
    screen.getByRole("button", {
      name: german.App.Seo.overview.rank.showRankings,
    }),
  ).toBeVisible();
});
