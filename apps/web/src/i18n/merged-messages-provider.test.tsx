import { render, screen } from "@testing-library/react";
import {
  NextIntlClientProvider,
  useTimeZone,
  useTranslations,
} from "next-intl";
import { describe, expect, it } from "vitest";

import { MergedMessagesProvider } from "@/i18n/merged-messages-provider";

function Probe() {
  const shell = useTranslations("App.Sidebar");
  const route = useTranslations("App.Seo");
  const timeZone = useTimeZone();
  return (
    <p>
      {shell("home")} / {route("title")} / {timeZone}
    </p>
  );
}

describe("MergedMessagesProvider", () => {
  it("adds route messages to the bag above it and keeps its time zone", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="Asia/Tokyo"
        messages={{ App: { Sidebar: { home: "Home" } } }}
      >
        <MergedMessagesProvider messages={{ App: { Seo: { title: "SEO" } } }}>
          <Probe />
        </MergedMessagesProvider>
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole("paragraph")).toHaveTextContent(
      "Home / SEO / Asia/Tokyo",
    );
  });
});
