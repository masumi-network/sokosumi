// @vitest-environment happy-dom

import type {
  CmoSpotCheckInput,
  CmoSpotCheckResult,
} from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SpotCheck } from "./spot-check";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(
  brand?: string,
  result: Partial<CmoSpotCheckResult> = {},
) {
  const check = vi.fn(
    async (input: CmoSpotCheckInput): Promise<CmoSpotCheckResult> => ({
      page: "https://brand.example/",
      phrase: input.phrase,
      repository: "not_requested",
      html: null,
      search: null,
      observations: [],
      ...result,
    }),
  );
  await act(async () =>
    root.render(
      <SpotCheck
        website="https://brand.example/"
        brand={brand}
        check={check}
      />,
    ),
  );
  return check;
}

function field<T extends Element = HTMLInputElement>(name: string) {
  const element = host.querySelector(`[name=${name}]`);
  if (!element) throw new Error(`No field ${name}`);
  return element as T;
}
const audit = () => field<HTMLSelectElement>("audit");

async function change(name: string, value: string) {
  const element = field<HTMLElement>(name);
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  )?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const click = (name: string) => act(async () => field(name).click());
const submit = () =>
  act(async () => {
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

async function fill() {
  await change("phrase", "Team pricing");
  await change("repository", "company/site");
}

describe("SpotCheck audit sharing", () => {
  it("keeps a check private by default", async () => {
    const check = await render();
    await fill();
    await submit();
    expect(check.mock.calls[0]?.[0]).not.toHaveProperty("shareWithNextAudit");
    expect(check.mock.calls[0]?.[0]).not.toHaveProperty("withdrawAuditShare");
  });

  it.each([undefined, "Oak & Co"])(
    "sends the opt-in once and says when it was not saved (%s)",
    async (brand) => {
      const check = await render(brand);
      await fill();
      await change("audit", "share");
      await submit();
      expect(check.mock.calls[0]?.[0]).toMatchObject({
        shareWithNextAudit: true,
      });
      expect(host.textContent).toContain("wasn’t saved");
      expect(host.textContent).toContain("older approval may still be active");
      expect(audit().value).toBe("private");
    },
  );

  it("confirms a saved comparison", async () => {
    await render(undefined, { sharedWithNextAudit: true });
    await fill();
    await change("audit", "share");
    await submit();
    expect(host.textContent).toContain("Comparison saved");
  });

  it.each(["page", "phrase", "intent", "repository", "file"])(
    "clears the choice when %s changes",
    async (name) => {
      await render();
      await change("audit", "share");
      await change(name, name === "intent" ? "buy" : "https://x.example/a");
      expect(audit().value).toBe("private");
    },
  );

  it.each(["private", "searchConsole"])(
    "clears the choice when the %s permission changes",
    async (name) => {
      await render();
      await change("audit", "share");
      await click(name);
      expect(audit().value).toBe("private");
    },
  );

  it("withdraws without private sources", async () => {
    const check = await render(undefined, { auditShareWithdrawn: true });
    await fill();
    await change("intent", "buy");
    await click("private");
    await click("searchConsole");
    await change("audit", "withdraw");
    expect(field("private").disabled).toBe(true);
    await submit();
    expect(check.mock.calls[0]?.[0]).toEqual({
      purpose: "seo",
      phrase: "withdraw",
      page: "https://brand.example/",
      searchConsole: false,
      withdrawAuditShare: true,
    });
    expect(host.textContent).toContain("was withdrawn");
    expect(host.textContent).toContain("can’t be recalled");
    expect(host.textContent).not.toContain("Search Console data unavailable");
  });

  it.each([undefined, "Oak & Co"])(
    "withdraws with no phrase, repository or file (%s)",
    async (brand) => {
      const check = await render(brand);
      await change("phrase", "");
      await change("file", "");
      await change("audit", "withdraw");
      expect(field("phrase").required).toBe(false);
      expect(field("repository").required).toBe(false);
      await submit();
      expect(check.mock.calls[0]?.[0]).toMatchObject({
        phrase: "withdraw",
        withdrawAuditShare: true,
      });
      expect(check.mock.calls[0]?.[0]).not.toHaveProperty("source");
      expect(host.textContent).toContain("Nothing was withdrawn");
      expect(host.textContent).toContain("can’t be recalled");
    },
  );
});
