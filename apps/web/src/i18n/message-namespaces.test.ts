import { describe, expect, it } from "vitest";
import {
  APP_SHELL_MESSAGE_PATHS,
  AUTH_MESSAGE_PATHS,
  PUBLIC_NEWSLETTER_MESSAGE_PATHS,
  ROUTE_MESSAGE_PATHS,
  SHARE_MESSAGE_PATHS,
} from "@/i18n/message-namespaces";
import { pickMessages } from "@/i18n/pick-messages";
import de from "../../messages/de.json";
import en from "../../messages/en.json";
import es from "../../messages/es.json";

describe("message namespaces", () => {
  it("provides public archive copy to clients outside the app group", () => {
    expect(PUBLIC_NEWSLETTER_MESSAGE_PATHS).toContain("PublicNewsletter");
    expect(PUBLIC_NEWSLETTER_MESSAGE_PATHS).toContain("Components");
    expect(PUBLIC_NEWSLETTER_MESSAGE_PATHS).toContain("CookieConsent");
  });
  it.each([
    ["en", en],
    ["de", de],
    ["es", es],
  ])(
    "gives public share pages the %s Download all and shared Job copy and no other App copy",
    (_, messages) => {
      const picked = pickMessages(messages, SHARE_MESSAGE_PATHS);
      expect(picked.Components).toEqual(messages.Components);
      expect(picked.App).toEqual({
        Agents: {
          Jobs: {
            Footer: messages.App.Agents.Jobs.Footer,
            Header: messages.App.Agents.Jobs.Header,
          },
        },
        Tasks: {
          Detail: { downloadAll: messages.App.Tasks.Detail.downloadAll },
        },
      });
      expect(Object.keys(messages.App.Tasks.Detail.downloadAll)).toEqual([
        "button",
      ]);
      expect(Object.keys(messages.Components.FilesArchive)).toEqual([
        "failed",
        "partial",
        "empty",
      ]);
    },
  );

  it("includes DesignMd on the auth bag so the setup wizard can generate brand copy", () => {
    expect(AUTH_MESSAGE_PATHS).toContain("App.DesignMd");
    expect(AUTH_MESSAGE_PATHS).toContain("Components");
    expect(AUTH_MESSAGE_PATHS).toContain("WorkspaceGate");
  });

  it("carries App.Error so the flows boundary is not raw keys", () => {
    // `(flows)/error.tsx` and the Core-unavailable notice on /setup both read
    // `App.Error`. Without it in this bag the card renders `App.Error.title`.
    expect(AUTH_MESSAGE_PATHS).toContain("App.Error");
  });

  it("keeps feature copy out of the shell every app page ships", () => {
    for (const feature of [
      "App.Seo",
      "App.Projects",
      "App.Account",
      "App.Tasks",
    ]) {
      expect(APP_SHELL_MESSAGE_PATHS).not.toContain(feature);
    }
    expect(ROUTE_MESSAGE_PATHS.seo).toContain("App.Seo");
  });

  it("gives an archived shared bot's page its Reactivate copy", () => {
    // `/soko-bots/[id]` renders `ReactivateSharedBotButton` inside this bag.
    const picked = pickMessages(en, ROUTE_MESSAGE_PATHS["soko-bot"]) as Partial<
      typeof en
    >;
    expect(picked.App?.SokoBots?.Shared?.Archived).toEqual(
      en.App.SokoBots.Shared.Archived,
    );
  });
});
