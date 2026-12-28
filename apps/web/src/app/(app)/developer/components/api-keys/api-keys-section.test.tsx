import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { CoreNetworkProvider } from "@/contexts/core-network-context";
import messages from "@/messages/en.json";
import { ApiKeysSection } from "./api-keys-section";
import type { ApiKeyRecord } from "./types";

const sampleKeys: ApiKeyRecord[] = [
  {
    id: "key_main",
    name: "Mainnet key",
    start: "soko_m",
    enabled: true,
    createdAt: new Date("2026-11-16T10:00:00Z"),
    network: "mainnet",
  } as ApiKeyRecord,
  {
    id: "key_pre",
    name: "Preprod key",
    start: "soko_p",
    prefix: "soko_preprod_",
    enabled: true,
    createdAt: new Date("2026-11-15T10:00:00Z"),
    network: "preprod",
  } as ApiKeyRecord,
];

vi.mock("./hooks/use-api-keys", () => ({
  useApiKeys: () => ({
    apiKeys: sampleKeys,
    isInitialLoading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    create: vi.fn(async () => ({ ok: true as const, value: { key: "k" } })),
    update: vi.fn(async () => ({ ok: true as const, value: undefined })),
    delete: vi.fn(async () => ({ ok: true as const, value: undefined })),
  }),
}));

function renderSection(network: "mainnet" | "preprod") {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CoreNetworkProvider network={network}>
        <ApiKeysSection />
      </CoreNetworkProvider>
    </NextIntlClientProvider>,
  );
}

describe("ApiKeysSection", () => {
  it("omits the Network column, badges, and create dialog hint on Mainnet", () => {
    renderSection("mainnet");

    const table = within(screen.getByRole("table"));
    expect(table.queryByText("Network")).not.toBeInTheDocument();
    expect(table.queryByText("Mainnet")).not.toBeInTheDocument();
    expect(table.queryByText("Preprod")).not.toBeInTheDocument();

    for (const item of screen.getAllByRole("listitem")) {
      expect(within(item).queryByText("Mainnet")).not.toBeInTheDocument();
      expect(within(item).queryByText("Preprod")).not.toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.queryByTestId("create-api-key-network-hint"),
    ).not.toBeInTheDocument();
  });

  it("shows the Network column, badges, and Preprod create dialog hint on Preprod", () => {
    renderSection("preprod");

    const table = within(screen.getByRole("table"));
    expect(table.getByText("Network")).toBeInTheDocument();
    expect(table.getByText("Mainnet")).toBeInTheDocument();
    expect(table.getByText("Preprod")).toBeInTheDocument();

    const items = screen.getAllByRole("listitem");
    expect(within(items[0]).getByText("Mainnet")).toBeInTheDocument();
    expect(within(items[1]).getByText("Preprod")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByTestId("create-api-key-network-hint")).toHaveTextContent(
      "This API key will work on Preprod.",
    );
  });
});
