import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../../../messages/en.json";
import { SeoAgentOrb } from "./seo-chat-turn";

describe("SeoAgentOrb", () => {
  it("cycles playful quips on click and renders an accessible button when interactive", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <SeoAgentOrb />
      </NextIntlClientProvider>,
    );
    const orb = screen.getByTestId("seo-agent-orb");
    expect(orb.tagName.toLowerCase()).toBe("button");
    expect(screen.queryByTestId("seo-agent-orb-quip")).toBeNull();

    fireEvent.click(orb);
    expect(screen.getByTestId("seo-agent-orb-quip")).toHaveTextContent(
      "Eyes on #1",
    );

    fireEvent.click(orb);
    expect(screen.getByTestId("seo-agent-orb-quip")).toHaveTextContent(
      "Spotted a quick win",
    );
  });

  it("renders a purely decorative orb with no button when interactive is false", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <h3>
          <SeoAgentOrb interactive={false} className="size-5" />
          <span>What to do next</span>
        </h3>
      </NextIntlClientProvider>,
    );
    expect(screen.queryByTestId("seo-agent-orb")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "What to do next" }),
    ).toBeVisible();
  });
});
