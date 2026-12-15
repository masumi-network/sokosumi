import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import { createFormats } from "@/i18n/time-format";

import messages from "../../../../../../messages/en.json";
import { SocialPostAlexaBadge } from "./social-post-alexa-badge";

vi.mock("next/image", () => import("@/test/next-image"));

describe("SocialPostAlexaBadge", () => {
  it("renders nothing when post is not approved by a human reviewer", () => {
    const { container } = render(
      <NextIntlClientProvider
        locale="en"
        messages={messages}
        formats={createFormats()}
      >
        <SocialPostAlexaBadge planning={null} />
      </NextIntlClientProvider>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders the Alexa-Approved badge when humanReview is approved", () => {
    render(
      <NextIntlClientProvider
        locale="en"
        messages={messages}
        formats={createFormats()}
      >
        <SocialPostAlexaBadge
          planning={{
            id: "entry-1",
            title: "Sample",
            format: "post",
            humanReview: {
              status: "approved",
              reviewerName: "Alexa",
              reviewedAt: "2026-12-14T12:00:00.000Z",
            },
          }}
        />
      </NextIntlClientProvider>,
    );

    const badge = screen.getByTestId("social-post-alexa-approved");
    expect(badge).toHaveTextContent("Alexa-Approved");
    expect(badge).toHaveAttribute(
      "title",
      "Alexa-Approved · Reviewed by our CMO",
    );
  });
});
