// @vitest-environment happy-dom

import type { CmoOverview } from "@sokosumi/core-client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cmoOverview } from "../../test-fixtures/cmo";
import { useAppEvents } from "./use-analytics";

describe("useAppEvents (CMO)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    delete (window as Window & { gtag?: unknown }).gtag;
    vi.unstubAllGlobals();
  });

  it("keeps wrapped action references stable while reading the newest overview", async () => {
    const gtag = vi.fn();
    (window as Window & { gtag?: typeof gtag }).gtag = gtag;
    const raw = {
      approveDraft: vi.fn(async (_id: string) => null),
    };
    const seen: Array<typeof raw> = [];

    function Probe({ overview }: { overview: CmoOverview }) {
      seen.push(useAppEvents(raw, overview));
      return null;
    }

    const first = cmoOverview({ drafts: [] });
    const second = cmoOverview({
      drafts: [
        {
          id: "draft-2",
          provider: "linkedin",
          text: "Hello",
          status: "NEEDS_APPROVAL",
          revision: 1,
          scheduledAt: null,
          publishedUrl: null,
          media: [],
        },
      ],
    });

    await act(async () => root.render(<Probe overview={first} />));
    await act(async () => root.render(<Probe overview={second} />));

    expect(seen[0]).toBe(seen[1]);
    await seen[0]?.approveDraft("draft-2");
    expect(raw.approveDraft).toHaveBeenCalledWith("draft-2");
    expect(gtag).toHaveBeenCalledWith("event", "post_approved", {
      network: "linkedin",
    });
  });
});
