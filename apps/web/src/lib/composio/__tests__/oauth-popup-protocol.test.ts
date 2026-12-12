import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import {
  buildComposioCallbackInlineScript,
  buildComposioHandoffInlineScript,
  buildZernioCallbackInlineScript,
  COMPOSIO_BOT_ID_STORAGE_KEY,
  COMPOSIO_HANDOFF_STORAGE_KEY,
  COMPOSIO_OAUTH_BROADCAST_CHANNEL,
  COMPOSIO_OAUTH_MESSAGE_TYPE,
  COMPOSIO_OAUTH_NONCE_STORAGE_KEY,
  getComposioOAuthPopupName,
  isComposioOAuthCallbackPayload,
  readComposioHandoff,
  rememberComposioBotId,
} from "@/lib/composio/oauth-popup-protocol";

describe("oauth-popup-protocol", () => {
  it("recognizes callback payloads", () => {
    expect(
      isComposioOAuthCallbackPayload({
        type: COMPOSIO_OAUTH_MESSAGE_TYPE,
        status: "success",
        connectionId: "conn_1",
        sessionUri: null,
        errorMessage: null,
        nonce: "nonce_123",
      }),
    ).toBe(true);
    expect(
      isComposioOAuthCallbackPayload({
        type: COMPOSIO_OAUTH_MESSAGE_TYPE,
        status: "success",
        connectionId: "conn_1",
        sessionUri: null,
        errorMessage: null,
      }),
    ).toBe(false);
    expect(isComposioOAuthCallbackPayload({ type: "other" })).toBe(false);
  });

  it("builds a self-contained inline callback script", () => {
    const script = buildComposioCallbackInlineScript();
    expect(script).toContain(COMPOSIO_OAUTH_BROADCAST_CHANNEL);
    expect(script).toContain("BroadcastChannel");
    expect(script).toContain("window.name");
    expect(script).toContain("nonce:nonce");
    expect(script).toContain("window.close");
  });

  it("isolates BroadcastChannel failures from opener postMessage delivery", () => {
    const script = buildComposioCallbackInlineScript();
    expect(script).toContain('typeof BroadcastChannel!=="undefined"');
    // Opener delivery must run after the BroadcastChannel try/catch, not inside it.
    expect(script).toMatch(/\}catch\(e\)\{\}\s*if\(window\.opener\)/);
  });
});

describe("callback delivery after cross-site navigation", () => {
  it.each([
    { source: "session storage", storedNonce: "attempt-123", name: "" },
    {
      source: "popup name",
      storedNonce: null,
      name: getComposioOAuthPopupName("attempt-123"),
    },
  ])(
    "delivers the $source nonce without redirecting to the bot verifier",
    ({ storedNonce, name }) => {
      const postMessage = vi.fn();
      const close = vi.fn();
      const channels: string[] = [];
      const getItem = vi.fn(() => storedNonce);
      const replace = vi.fn();
      const removeItem = vi.fn();
      class CallbackChannel {
        constructor(name: string) {
          channels.push(name);
        }
        postMessage = postMessage;
        close = vi.fn();
      }

      runInNewContext(buildComposioCallbackInlineScript(), {
        URLSearchParams,
        BroadcastChannel: CallbackChannel,
        setTimeout: vi.fn(),
        window: {
          sessionStorage: { getItem, removeItem },
          name,
          opener: null,
          location: {
            origin: "https://app.sokosumi.com",
            replace,
            search:
              "?session_uri=https%3A%2F%2Fbackend.composio.dev%2Fsession%2Fone-use",
          },
          addEventListener: vi.fn(),
          close,
        },
      });

      expect(channels).toEqual([
        `${COMPOSIO_OAUTH_BROADCAST_CHANNEL}:attempt-123`,
      ]);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          nonce: "attempt-123",
          connectionId: null,
          sessionUri: "https://backend.composio.dev/session/one-use",
          status: "success",
        }),
      );
      expect(getItem).toHaveBeenCalledWith(COMPOSIO_OAUTH_NONCE_STORAGE_KEY);
      expect(removeItem).toHaveBeenCalledWith(COMPOSIO_OAUTH_NONCE_STORAGE_KEY);
      expect(close).toHaveBeenCalledOnce();
      expect(replace).not.toHaveBeenCalled();
    },
  );
});

describe("same-tab Composio verification", () => {
  it.each(["session_uri", "sessionUri"])(
    "forwards %s to the signed-in bot verifier without using popup delivery",
    (parameter) => {
      const sessionUri =
        "session_token&returnUrl=https://untrusted.example/?a=1#fragment";
      const replace = vi.fn();
      const postMessage = vi.fn();
      const close = vi.fn();
      const broadcast = vi.fn();
      const query = new URLSearchParams({
        [parameter]: sessionUri,
        returnUrl: "https://untrusted.example/",
        userId: "someone-else",
      });

      runInNewContext(buildComposioCallbackInlineScript(), {
        URLSearchParams,
        BroadcastChannel: broadcast,
        setTimeout: vi.fn(),
        window: {
          sessionStorage: { getItem: () => null, removeItem: vi.fn() },
          name: "",
          opener: { postMessage },
          location: {
            origin: "https://preprod.sokosumi.com",
            search: `?${query}`,
            replace,
          },
          addEventListener: vi.fn(),
          close,
        },
      });

      expect(replace).toHaveBeenCalledExactlyOnceWith(
        `/personal-assistant/integrations/verify?session_uri=${encodeURIComponent(sessionUri)}&__sokosumi_owner_verification=1`,
      );
      expect(broadcast).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  it("does not redeem a callback without a session or popup nonce", () => {
    const replace = vi.fn();
    runInNewContext(buildComposioCallbackInlineScript(), {
      URLSearchParams,
      window: {
        sessionStorage: { getItem: () => null, removeItem: vi.fn() },
        name: "",
        location: { search: "?status=success", replace },
      },
    });
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("same-tab verification for a shared Soko Bot", () => {
  const BOT_ID = "8a7f2c1e-4b3d-4e5f-9a8b-1c2d3e4f5a6b";

  function runCallback(stored: Record<string, string>) {
    const replace = vi.fn();
    const removeItem = vi.fn();
    runInNewContext(buildComposioCallbackInlineScript(), {
      URLSearchParams,
      window: {
        sessionStorage: {
          getItem: (key: string) => stored[key] ?? null,
          removeItem,
        },
        name: "",
        location: {
          origin: "https://app.sokosumi.com",
          search: `?session_uri=one-use&botId=${encodeURIComponent("attacker")}`,
          replace,
        },
      },
    });
    return { replace, removeItem };
  }

  it("forwards the bot id the tab remembered, and forgets it", () => {
    const { replace, removeItem } = runCallback({
      [COMPOSIO_BOT_ID_STORAGE_KEY]: BOT_ID,
    });
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      `/personal-assistant/integrations/verify?session_uri=one-use&__sokosumi_owner_verification=1&botId=${BOT_ID}`,
    );
    expect(removeItem).toHaveBeenCalledWith(COMPOSIO_BOT_ID_STORAGE_KEY);
  });

  it("ignores a botId on Composio's query and verifies the caller's own bot", () => {
    const { replace } = runCallback({});
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      "/personal-assistant/integrations/verify?session_uri=one-use&__sokosumi_owner_verification=1",
    );
  });

  it("remembers a shared bot and clears it for the caller's own bot", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    try {
      rememberComposioBotId(BOT_ID);
      expect(store.get(COMPOSIO_BOT_ID_STORAGE_KEY)).toBe(BOT_ID);
      rememberComposioBotId(null);
      expect(store.has(COMPOSIO_BOT_ID_STORAGE_KEY)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("hand-off from another first-party app", () => {
  it("accepts only Composio's pages out and first-party pages back", () => {
    const read = (to: string, back: string) =>
      readComposioHandoff(
        new URLSearchParams({ to, return: back, connection: "ca_1" }),
      );
    expect(
      read(
        "https://connect.composio.dev/link/abc",
        "https://app.cmo.xyz/connect/callback",
      ),
    ).toEqual({
      to: "https://connect.composio.dev/link/abc",
      returnUrl: "https://app.cmo.xyz/connect/callback",
      connectionId: "ca_1",
    });
    expect(
      read("https://evil.example/link", "https://app.cmo.xyz/connect/callback"),
    ).toBeNull();
    expect(
      read("https://connect.composio.dev/link/abc", "https://evil.example/"),
    ).toBeNull();
  });

  it("remembers the return address, then leaves for Composio", () => {
    const setItem = vi.fn();
    const replace = vi.fn();
    runInNewContext(
      buildComposioHandoffInlineScript({
        to: "https://connect.composio.dev/link/abc",
        returnUrl: "https://app.cmo.xyz/connect/callback",
        connectionId: "ca_1",
      }),
      { window: { sessionStorage: { setItem }, location: { replace } } },
    );
    expect(setItem.mock.calls[0]?.[0]).toBe(COMPOSIO_HANDOFF_STORAGE_KEY);
    expect(JSON.parse(setItem.mock.calls[0]?.[1])).toMatchObject({
      returnUrl: "https://app.cmo.xyz/connect/callback",
      connectionId: "ca_1",
    });
    expect(replace).toHaveBeenCalledWith(
      "https://connect.composio.dev/link/abc",
    );
  });

  it.each([
    {
      host: "app.sokosumi.com",
      returnUrl: "https://app.cmo.xyz/connect/callback",
      expected:
        "https://app.cmo.xyz/connect/callback?session_uri=one-use&connected_account_id=ca_1",
    },
    {
      // Only the Preprod host returns to a preview.
      host: "preprod.sokosumi.com",
      returnUrl:
        "https://sokosumi-app-preprod-git-feat-seo-workspace.preview.sokosumi.com/seo/connections/callback?provider=ga4&viewer=alice&organization=team&seo_state=attempt-123",
      expected:
        "https://sokosumi-app-preprod-git-feat-seo-workspace.preview.sokosumi.com/seo/connections/callback?provider=ga4&viewer=alice&organization=team&seo_state=attempt-123&session_uri=one-use&connected_account_id=ca_1",
    },
  ])(
    "sends Composio's callback to $returnUrl with its exact connection",
    ({ host, returnUrl, expected }) => {
      const replace = vi.fn();
      const removeItem = vi.fn();
      const stored = JSON.stringify({
        returnUrl,
        connectionId: "ca_1",
        at: Date.now(),
      });
      runInNewContext(buildComposioCallbackInlineScript(), {
        URL,
        URLSearchParams,
        window: {
          sessionStorage: {
            getItem: (key: string) =>
              key === COMPOSIO_HANDOFF_STORAGE_KEY ? stored : null,
            removeItem,
          },
          name: "",
          location: {
            origin: `https://${host}`,
            hostname: host,
            search: "?session_uri=one-use",
            replace,
          },
        },
      });
      expect(replace).toHaveBeenCalledExactlyOnceWith(expected);
      expect(removeItem).toHaveBeenCalledWith(COMPOSIO_HANDOFF_STORAGE_KEY);
    },
  );

  it("survives a mobile native-app redirect into a new browser tab via localStorage fallback", () => {
    const localStore = new Map<string, string>();
    const tab1Session = new Map<string, string>();
    const handoffReplace = vi.fn();

    // Tab 1 (CMO -> /composio/handoff): writes both sessionStorage and localStorage.
    runInNewContext(
      buildComposioHandoffInlineScript({
        to: "https://connect.composio.dev/link/x-mobile",
        returnUrl:
          "https://app.cmo.xyz/connect/callback?from=app&project=proj-1",
        connectionId: "ca_mobile_1",
      }),
      {
        window: {
          name: "",
          sessionStorage: {
            setItem: (k: string, v: string) => tab1Session.set(k, v),
            removeItem: (k: string) => tab1Session.delete(k),
          },
          localStorage: {
            setItem: (k: string, v: string) => localStore.set(k, v),
            removeItem: (k: string) => localStore.delete(k),
          },
          location: { replace: handoffReplace },
        },
      },
    );
    expect(localStore.has(COMPOSIO_HANDOFF_STORAGE_KEY)).toBe(true);

    // Tab 2 (opened by native X app on mobile): empty sessionStorage, shared localStorage.
    const tab2Replace = vi.fn();
    runInNewContext(buildComposioCallbackInlineScript(), {
      URL,
      URLSearchParams,
      window: {
        name: "",
        sessionStorage: {
          getItem: () => null,
          removeItem: vi.fn(),
        },
        localStorage: {
          getItem: (k: string) => localStore.get(k) ?? null,
          removeItem: (k: string) => localStore.delete(k),
        },
        location: {
          origin: "https://app.sokosumi.com",
          hostname: "app.sokosumi.com",
          search: "?session_uri=mobile-one-use",
          replace: tab2Replace,
        },
      },
    });

    expect(tab2Replace).toHaveBeenCalledExactlyOnceWith(
      "https://app.cmo.xyz/connect/callback?from=app&project=proj-1&session_uri=mobile-one-use&connected_account_id=ca_mobile_1",
    );
    expect(localStore.has(COMPOSIO_HANDOFF_STORAGE_KEY)).toBe(false);
  });

  it("does not hijack another connection when localStorage holds a different connectionId, and clears localStorage on Soko Bot connect", () => {
    const localStore = new Map<string, string>([
      [
        COMPOSIO_HANDOFF_STORAGE_KEY,
        JSON.stringify({
          returnUrl: "https://app.cmo.xyz/connect/callback?project=proj-1",
          connectionId: "ca_cmo_other",
          popupNonce: null,
          at: Date.now(),
        }),
      ],
    ]);
    const replace = vi.fn();
    runInNewContext(buildComposioCallbackInlineScript(), {
      URL,
      URLSearchParams,
      window: {
        name: "",
        sessionStorage: { getItem: () => null, removeItem: vi.fn() },
        localStorage: {
          getItem: (k: string) => localStore.get(k) ?? null,
          removeItem: (k: string) => localStore.delete(k),
        },
        location: {
          origin: "https://app.sokosumi.com",
          hostname: "app.sokosumi.com",
          search: "?session_uri=bot-session&connected_account_id=ca_bot_mine",
          replace,
        },
      },
    });

    // Different connectionId: stays on Sokosumi verifier and leaves CMO handoff untouched.
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      "/personal-assistant/integrations/verify?session_uri=bot-session&__sokosumi_owner_verification=1",
    );
    expect(localStore.has(COMPOSIO_HANDOFF_STORAGE_KEY)).toBe(true);

    // Starting a Soko Bot integration clears any abandoned localStorage CMO handoff.
    const botSession = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        setItem: (k: string, v: string) => botSession.set(k, v),
        removeItem: (k: string) => botSession.delete(k),
      },
      localStorage: {
        removeItem: (k: string) => localStore.delete(k),
      },
    });
    try {
      rememberComposioBotId(null);
      expect(localStore.has(COMPOSIO_HANDOFF_STORAGE_KEY)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ignores localStorage handoff entries without a connectionId or older than 3 minutes", () => {
    for (const entry of [
      {
        returnUrl: "https://app.cmo.xyz/connect/callback?project=proj-1",
        connectionId: null,
        popupNonce: null,
        at: Date.now(),
      },
      {
        returnUrl: "https://app.cmo.xyz/connect/callback?project=proj-1",
        connectionId: "ca_stale",
        popupNonce: null,
        at: Date.now() - 4 * 60_000,
      },
    ]) {
      const localStore = new Map<string, string>([
        [COMPOSIO_HANDOFF_STORAGE_KEY, JSON.stringify(entry)],
      ]);
      const replace = vi.fn();
      runInNewContext(buildComposioCallbackInlineScript(), {
        URL,
        URLSearchParams,
        window: {
          name: "",
          sessionStorage: { getItem: () => null, removeItem: vi.fn() },
          localStorage: {
            getItem: (k: string) => localStore.get(k) ?? null,
            removeItem: (k: string) => localStore.delete(k),
          },
          location: {
            origin: "https://app.sokosumi.com",
            hostname: "app.sokosumi.com",
            search: "?session_uri=one-use",
            replace,
          },
        },
      });
      expect(replace).toHaveBeenCalledExactlyOnceWith(
        "/personal-assistant/integrations/verify?session_uri=one-use&__sokosumi_owner_verification=1",
      );
    }
  });
});

describe("Zernio TikTok popup", () => {
  const success =
    "connected=tiktok&profileId=p1&accountId=a1&connection=zernio:p1&proof=secret";

  it.each([
    [success, "success"],
    ["connection=zernio:p1&proof=secret", "success"],
    [success.replace("profileId=p1", "username=pilot"), "success"],
    [success + "&error_message=denied", "error"],
    [success + "&error=denied", "error"],
    [success.replace("profileId=p1", "profileId=other"), "error"],
    [success.replace("proof=secret", ""), "error"],
    ["error=access_denied", "error"],
  ])("delivers the matching attempt outcome for %s", (search, status) => {
    const postMessage = vi.fn();
    const close = vi.fn();
    runInNewContext(buildZernioCallbackInlineScript(), {
      URLSearchParams,
      setTimeout: vi.fn(),
      window: {
        sessionStorage: { getItem: () => "nonce1", removeItem: vi.fn() },
        opener: { postMessage },
        location: { search, origin: "https://app.sokosumi.com" },
        addEventListener: vi.fn(),
        close,
      },
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        nonce: "nonce1",
        status,
        callbackProof: status === "success" ? "secret" : undefined,
      }),
      "https://app.sokosumi.com",
    );
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("Zernio LinkedIn popup", () => {
  const waiting =
    "connection=zernio:p1&proof=secret&connectionId=conn_1&connection_status=awaiting_selection";
  const kept =
    "connected=linkedin&profileId=p1&accountId=a1&connection=zernio:p1&proof=secret";

  function run(search: string) {
    const postMessage = vi.fn();
    runInNewContext(buildZernioCallbackInlineScript(), {
      URLSearchParams,
      setTimeout: vi.fn(),
      window: {
        sessionStorage: { getItem: () => "nonce1", removeItem: vi.fn() },
        opener: { postMessage },
        location: { search, origin: "https://app.sokosumi.com" },
        addEventListener: vi.fn(),
        close: vi.fn(),
      },
    });
    return postMessage.mock.calls[0]?.[0];
  }

  it("hands a sign-in that waits for its account to the page with Zernio's connection", () => {
    expect(run(waiting)).toMatchObject({
      status: "success",
      connectionId: "zernio:p1",
      callbackProof: "secret",
      zernioConnectionId: "conn_1",
    });
  });

  it("uses the saved connection when the picker redirect omits its id", () => {
    expect(run(waiting.replace("connectionId=conn_1&", ""))).toMatchObject({
      status: "success",
      callbackProof: "secret",
      zernioConnectionId: undefined,
    });
  });

  it("finishes a sign-in Zernio kept at once, with no connection to pick on", () => {
    expect(run(kept)).toMatchObject({
      status: "success",
      callbackProof: "secret",
      zernioConnectionId: undefined,
    });
  });

  it.each([
    [waiting + "&error=oauth_denied", "a denied sign-in"],
    [waiting + "&profileId=p2", "wrong profile"],
    [waiting + "&error_message=denied", "provider error"],
    [
      waiting.replace(
        "connection_status=awaiting_selection",
        "connection_status=connected",
      ),
      "not waiting for a pick",
    ],
    [
      waiting.replace("connection=zernio:p1", "connection=ca_1"),
      "not a Zernio sign-in",
    ],
    [kept.replace("profileId=p1", "profileId=p2"), "another profile"],
  ])("refuses %s (%s)", (search) => {
    expect(run(search)).toMatchObject({
      status: "error",
      callbackProof: undefined,
      zernioConnectionId: undefined,
    });
  });
});
