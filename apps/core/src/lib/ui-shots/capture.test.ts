import { describe, expect, it } from "vitest";
import { shotUrl, uiShotsUrls } from "./capture";
import { UiShotsError } from "./errors";

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(UiShotsError);
    expect((error as UiShotsError).failure).toBe("refused");
    return (error as UiShotsError).message;
  }
  throw new Error("Expected a refusal");
}

describe("which addresses UI shots may film", () => {
  it("takes a public https page and drops its fragment", () => {
    expect(shotUrl("https://www.example.com/pricing#plans").href).toBe(
      "https://www.example.com/pricing",
    );
  });

  it("refuses plain http", () => {
    expect(refusal(() => shotUrl("http://www.example.com/"))).toBe(
      "UI shots film https pages only.",
    );
  });

  it.each([
    "https://10.0.0.1/",
    "https://127.0.0.1/admin",
    "https://[::1]/",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/",
    "https://intranet/",
    "https://printer.local/",
    "https://grafana.internal/",
  ])("refuses the private host %s", (address) => {
    expect(refusal(() => shotUrl(address))).toBe(
      "UI shots film public websites only.",
    );
  });

  it.each([
    "https://sokosumi.com/",
    "https://app.sokosumi.com/tasks",
    "https://preview-123.preview.sokosumi.com/",
    "https://app.cmo.xyz/",
    "https://cmo.xyz./",
  ])("refuses Sokosumi and CMO.xyz: %s", (address) => {
    expect(refusal(() => shotUrl(address))).toBe(
      "UI shots cannot film Sokosumi or CMO.xyz pages.",
    );
  });

  it.each([
    "https://www.example.com/login",
    "https://www.example.com/sign-in?next=/",
    "https://www.example.com/account/billing",
    "https://www.example.com/oauth/authorize",
  ])("refuses the sign-in or account page %s", (address) => {
    expect(refusal(() => shotUrl(address))).toBe(
      "UI shots film public pages, not sign-in or account pages.",
    );
  });

  it("refuses an address that carries a key, a session or credentials", () => {
    expect(refusal(() => shotUrl("https://www.example.com/?token=abc"))).toBe(
      "Remove the key or session from the address.",
    );
    expect(
      refusal(() => shotUrl("https://www.example.com/app?session_id=1")),
    ).toBe("Remove the key or session from the address.");
    expect(refusal(() => shotUrl("https://me:secret@www.example.com/"))).toBe(
      "Remove the sign-in details from the address.",
    );
  });
});

describe("the pages of one job", () => {
  it("adds up to two paths of the same site, once each", () => {
    expect(
      uiShotsUrls("https://www.example.com/", ["/pricing", "/pricing"], {
        evalLane: false,
      }),
    ).toEqual(["https://www.example.com/", "https://www.example.com/pricing"]);
  });

  it("refuses another site, a third path, and a refused path", () => {
    const live = { evalLane: false };
    expect(
      refusal(() =>
        uiShotsUrls("https://www.example.com/", ["https://other.com/"], live),
      ),
    ).toBe("Extra pages must be on the same site as the first.");
    expect(
      refusal(() =>
        uiShotsUrls("https://www.example.com/", ["/a", "/b", "/c"], live),
      ),
    ).toBe("UI shots film at most 3 pages.");
    expect(
      refusal(() => uiShotsUrls("https://www.example.com/", ["/login"], live)),
    ).toBe("UI shots film public pages, not sign-in or account pages.");
  });

  it("in an eval lane takes only the eval web world's pages", () => {
    expect(
      uiShotsUrls("https://cal.com/pricing", [], { evalLane: true }),
    ).toEqual(["https://cal.com/pricing"]);
    expect(
      refusal(() =>
        uiShotsUrls("https://www.example.com/", [], { evalLane: true }),
      ),
    ).toBe("In an eval lane UI shots film eval web world pages only.");
  });
});
