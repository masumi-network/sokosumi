import {
  type CallToolResult,
  InMemoryTransport,
} from "@modelcontextprotocol/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CMO_TODAY } from "../../../harness/fixtures.ts";
import { CMO_BRAND } from "../../cmo/shell.tsx";
import { BrandedShell } from "../../shell/BrandedShell.tsx";
import { Today } from "./Today.tsx";
import { CmoTodayResult } from "./today.ts";

vi.mock("../../cmo/cmo.css", () => ({}));

/** A fake host and what the view sent it. */
async function openToday(
  result: CallToolResult,
  {
    answer = async () => CMO_TODAY.result,
    serverTools = true,
  }: { answer?: () => Promise<CallToolResult>; serverTools?: boolean } = {},
) {
  const [hostSide, viewSide] = InMemoryTransport.createLinkedPair();
  const bridge = new AppBridge(
    null,
    { name: "test-host", version: "1.0.0" },
    { openLinks: {}, ...(serverTools && { serverTools: {} }) },
    { hostContext: { locale: "en-US", timeZone: "UTC" } },
  );
  const sent = { links: vi.fn(), calls: vi.fn() };
  bridge.onopenlink = async ({ url }) => {
    sent.links(url);
    return {};
  };
  bridge.oncalltool = async ({ name, arguments: args }) => {
    sent.calls(name, args);
    return answer();
  };
  const initialized = new Promise<void>((resolve) => {
    bridge.oninitialized = () => resolve();
  });
  await bridge.connect(hostSide);

  const app = new App(
    { name: "test-view", version: "1.0.0" },
    {},
    { autoResize: false },
  );
  render(
    <BrandedShell
      brand={CMO_BRAND}
      app={app}
      transport={viewSide}
      schema={CmoTodayResult}
      refreshTool="cuso_get_status"
      refreshArgs={{ section: "overview" }}
    >
      {(data, context) => <Today data={data} context={context} />}
    </BrandedShell>,
  );
  await act(() => initialized);
  await act(() => bridge.sendToolInput({ arguments: CMO_TODAY.input }));
  await act(() => bridge.sendToolResult(result));
  return sent;
}

const click = (element: HTMLElement) =>
  act(async () => fireEvent.click(element));

afterEach(cleanup);

describe("CMO Today", () => {
  it("leads with where Cuso stands, the business and its site", async () => {
    await openToday(CMO_TODAY.result);

    expect(
      screen.getByRole("heading", { level: 1, name: "Cuso is on it." }),
    ).toBeTruthy();
    expect(screen.getByText("Northwind Coffee")).toBeTruthy();
    expect(screen.getByText("northwind.coffee")).toBeTruthy();
    expect(screen.queryByText(/never shows/)).toBeNull();
  });

  it("lists what needs the owner, with one primary button", async () => {
    await openToday({
      ...CMO_TODAY.result,
      structuredContent: CMO_TODAY.overview({ activeChannels: [] }),
    });

    const needs = screen.getByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("2")).toBeTruthy();
    expect(
      within(needs)
        .getAllByRole("listitem")
        .map((row) => row.querySelector("b")?.textContent),
    ).toEqual(["4 posts wait for your OK", "Connect a channel"]);
    expect(
      within(needs).getByRole("button", { name: "Review posts" }).className,
    ).toContain("font-bold");
    expect(
      within(needs).getByRole("button", { name: "Connect" }).className,
    ).not.toContain("font-bold");
  });

  it("opens the page in CMO and approves nothing itself", async () => {
    const sent = await openToday(CMO_TODAY.result);

    await click(screen.getByRole("button", { name: "Review posts" }));

    expect(sent.links).toHaveBeenCalledWith("https://app.cmo.xyz/calendar");
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
    expect(sent.calls).not.toHaveBeenCalled();
  });

  it("opens no link without CMO's base URL on the result", async () => {
    await openToday({ ...CMO_TODAY.result, _meta: {} } as CallToolResult);

    expect(screen.queryByRole("button", { name: "Review posts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open CMO.XYZ" })).toBeNull();
  });

  it("counts the month with one number and a bar", async () => {
    await openToday(CMO_TODAY.result);

    const month = screen.getByRole("region", { name: "This month" });
    expect(within(month).getByText("18 of 30 posts made")).toBeTruthy();
    expect(
      within(month).getByRole("progressbar").getAttribute("aria-valuenow"),
    ).toBe("18");
    expect(within(month).getByText("9 out")).toBeTruthy();
  });

  it("shows what goes out next and the connected channels", async () => {
    await openToday(CMO_TODAY.result);

    const next = screen.getByRole("region", { name: "Up next" });
    expect(within(next).getAllByRole("listitem")).toHaveLength(3);
    expect(within(next).getByText("Dec 18 · Scheduled")).toBeTruthy();
    expect(within(next).getByText("Dec 19 · Planned")).toBeTruthy();
    const channels = screen.getByRole("region", { name: "Channels" });
    expect(within(channels).getByText("@northwindcoffee")).toBeTruthy();
  });

  it("shows the hiring steps while Cuso is hired", async () => {
    await openToday(CMO_TODAY.hiring);

    const steps = screen.getByRole("list", { name: "Hiring steps" });
    expect(
      within(steps)
        .getAllByRole("listitem")
        .find((step) => step.getAttribute("aria-current") === "step")
        ?.textContent,
    ).toBe("3Plan");
    expect(screen.getByText("Approve your strategy")).toBeTruthy();
  });

  it("refreshes through cuso_get_status's overview", async () => {
    const sent = await openToday(CMO_TODAY.result);

    await click(screen.getByRole("button", { name: "Refresh" }));

    expect(sent.calls).toHaveBeenCalledWith("cuso_get_status", {
      projectId: CMO_TODAY.input.projectId,
      section: "overview",
    });
  });

  it("shows CMO's own error state", async () => {
    await openToday({
      content: [{ type: "text", text: "Cuso not found" }],
      isError: true,
    });

    expect(
      screen.getByRole("heading", { name: "This could not load" }),
    ).toBeTruthy();
  });
});
