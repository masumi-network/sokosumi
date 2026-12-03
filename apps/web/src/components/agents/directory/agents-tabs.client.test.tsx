import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "@/../messages/en.json";

const path = vi.hoisted(() => ({ current: "/personal-assistant" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

import { AgentsTabs } from "./agents-tabs.client";

function ui() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <AgentsTabs />
    </NextIntlClientProvider>,
  );
}

describe("AgentsTabs", () => {
  it("marks Settings on the personal Soko Bot page", () => {
    path.current = "/personal-assistant";
    ui();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Agents" })).toHaveAttribute(
      "href",
      "/agents",
    );
  });

  it("marks Agents on the team page", () => {
    path.current = "/agents";
    ui();
    expect(screen.getByRole("link", { name: "Agents" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/personal-assistant",
    );
  });

  it("shows nothing on a bot's or an agent's own page", () => {
    path.current = "/agents/soko-bots/bot-1";
    const { container } = ui();
    expect(container).toBeEmptyDOMElement();
  });
});
