import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import { createMockCoreAgent } from "@/lib/helpers/__tests__/fixtures/core-agent";
import messages from "@/messages/en.json";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/agents/agent-1",
  useSearchParams: () => new URLSearchParams(),
}));

import { AgentDetail } from "./agent-detail";

// Work is priced per Task or Job, so a price here would be a wrong promise.
it("shows an Agent's profile without a price or a Hire button", () => {
  const agent = createMockCoreAgent();
  const { container } = render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <AgentDetail
        agent={agent}
        executedJobsCount={4}
        averageExecutionDuration={null}
        ratingStats={{ total: 0, average: 0 }}
      />
    </NextIntlClientProvider>,
  );

  expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
  expect(container).not.toHaveTextContent(/credits?|price|hire/i);
});
