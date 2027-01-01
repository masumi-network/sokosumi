import {
  claimCmoReferral,
  listCmoCusos,
  redeemCmoVipInvite,
} from "@sokosumi/core-client";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";

import { hasSessionCookie, renewSession } from "./lib/auth";
import { config, proxy } from "./proxy";

/** CMO's public origin, as `getAuth().options.baseURL` reports it. */
const cmo = vi.hoisted(() => ({ baseURL: "https://app.cmo.xyz" }));

vi.mock("./lib/auth", () => ({
  getAuth: vi.fn(() => ({ options: { baseURL: cmo.baseURL } })),
  hasSessionCookie: vi.fn(() => false),
  renewSession: vi.fn(),
}));

vi.mock("@sokosumi/core-client", () => ({
  claimCmoReferral: vi.fn(),
  listCmoCusos: vi.fn(),
  redeemCmoVipInvite: vi.fn(),
}));
vi.mock("./lib/core", () => ({
  asSignedInPersonInPage: vi.fn(async () => ({})),
}));

afterEach(() => {
  cmo.baseURL = "https://app.cmo.xyz";
  vi.unstubAllEnvs();
  vi.mocked(renewSession).mockReset();
  vi.mocked(listCmoCusos).mockReset();
  vi.mocked(redeemCmoVipInvite).mockReset();
});

it("gives a link preview bot the CMO.XYZ card instead of Sokosumi's sign in", async () => {
  for (const userAgent of [
    "facebookexternalhit/1.1 Facebot Twitterbot/1.0",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "LinkedInBot/1.0 (compatible; Mozilla/5.0)",
    "WhatsApp/2.23.20.0",
  ]) {
    const response = await proxy(
      new NextRequest("https://app.cmo.xyz/settings?invite=1", {
        headers: { "user-agent": userAgent },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    const html = await response.text();
    expect(html).toContain(
      '<meta property="og:image" content="https://www.cmo.xyz/assets/og-image.png?v=4" />',
    );
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image" />',
    );
    expect(html).toContain(
      '<meta property="og:url" content="https://app.cmo.xyz/settings?invite=1" />',
    );
    expect(html).not.toMatch(/sokosumi/i);
  }
  expect(renewSession).not.toHaveBeenCalled();
});

it("lets the home page send a signed-out visitor on to sign in", async () => {
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );

  const response = await proxy(new NextRequest("https://app.cmo.xyz/"));

  expect(response.headers.has("x-middleware-rewrite")).toBe(false);
});

it("renders the app for a visitor with a session", async () => {
  vi.mocked(hasSessionCookie).mockReturnValueOnce(true);
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );

  const response = await proxy(new NextRequest("https://app.cmo.xyz/"));

  expect(response.headers.has("x-middleware-rewrite")).toBe(false);
});

it("forgets the sign out once someone is signed in", async () => {
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );
  const visit = () =>
    proxy(
      new NextRequest("https://app.cmo.xyz/login", {
        headers: { cookie: "cmo-signed-out=1" },
      }),
    );

  const signedOut = await visit();
  vi.mocked(hasSessionCookie).mockReturnValueOnce(true);
  const signedIn = await visit();

  expect(signedOut.cookies.has("cmo-signed-out")).toBe(false);
  expect(signedIn.cookies.get("cmo-signed-out")?.value).toBe("");
});

it("opens a post link after the sign in it needed", async () => {
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );

  const signedOut = await proxy(
    new NextRequest("https://app.cmo.xyz/?project=p-1&post=entry-7"),
  );
  const kept = signedOut.cookies.get("cmo-open-post")?.value;
  expect(kept).toBe("p-1:entry-7");

  vi.mocked(hasSessionCookie).mockReturnValueOnce(true);
  const back = await proxy(
    new NextRequest("https://app.cmo.xyz/?signed_in=1", {
      headers: { cookie: `cmo-open-post=${kept}` },
    }),
  );
  expect(back.headers.get("location")).toBe(
    "https://app.cmo.xyz/?project=p-1&post=entry-7&signed_in=1",
  );
  expect(back.cookies.get("cmo-open-post")?.value).toBe("");

  const odd = await proxy(
    new NextRequest("https://app.cmo.xyz/?project=p-1&post=%2F%2Fevil.com"),
  );
  expect(odd.cookies.has("cmo-open-post")).toBe(false);
});

it("remembers on this device the Cuso an address opens", async () => {
  vi.mocked(hasSessionCookie).mockReturnValue(true);
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );

  vi.mocked(listCmoCusos).mockResolvedValue({
    data: { data: { cusos: [{ projectId: "project-2" }], mayHire: true } },
  } as Awaited<ReturnType<typeof listCmoCusos>>);

  const opened = await proxy(
    new NextRequest("https://app.cmo.xyz/strategy?project=project-2"),
  );
  expect(opened.cookies.get("cmo-last-cuso")).toMatchObject({
    value: "project-2",
    httpOnly: true,
    maxAge: 60 * 60 * 24 * 365,
  });

  const unavailable = await proxy(
    new NextRequest("https://app.cmo.xyz/?project=project-gone", {
      headers: { cookie: "cmo-last-cuso=project-2" },
    }),
  );
  expect(unavailable.cookies.get("cmo-last-cuso")).toBeUndefined();

  const plain = await proxy(new NextRequest("https://app.cmo.xyz/strategy"));
  expect(plain.cookies.get("cmo-last-cuso")).toBeUndefined();
  vi.mocked(hasSessionCookie).mockReturnValue(false);
});

function visitWithInvite(
  url: string,
  answer: { status: number; alreadyClaimed?: boolean },
) {
  vi.mocked(hasSessionCookie).mockReturnValueOnce(true);
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );
  vi.mocked(redeemCmoVipInvite).mockResolvedValue({
    data:
      answer.alreadyClaimed === undefined
        ? undefined
        : { data: { redeemed: true, alreadyClaimed: answer.alreadyClaimed } },
    response: new Response(null, { status: answer.status }),
  } as Awaited<ReturnType<typeof redeemCmoVipInvite>>);
  return proxy(
    new NextRequest(url, { headers: { cookie: "cmo-vip-invite=vip_1234" } }),
  );
}

it("opens the hire form once an invite is claimed", async () => {
  const response = await visitWithInvite("https://app.cmo.xyz/?signed_in=1", {
    status: 200,
    alreadyClaimed: false,
  });

  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe(
    "https://app.cmo.xyz/?signed_in=1&hire=1&invited=1",
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  // Kept, the invite would be claimed again on the next page.
  expect(response.cookies.get("cmo-vip-invite")?.value).toBe("");
});

it("opens the page as usual for an invite that is not newly claimed", async () => {
  for (const [url, answer] of [
    ["https://app.cmo.xyz/", { status: 200, alreadyClaimed: true }],
    ["https://app.cmo.xyz/", { status: 409 }],
    ["https://app.cmo.xyz/", { status: 503 }],
    [
      "https://app.cmo.xyz/?project=project-1",
      { status: 200, alreadyClaimed: false },
    ],
  ] as const) {
    if (url.includes("project="))
      vi.mocked(listCmoCusos).mockResolvedValue({
        data: { data: { cusos: [], mayHire: true } },
      } as unknown as Awaited<ReturnType<typeof listCmoCusos>>);
    const response = await visitWithInvite(url, answer);
    expect(response.headers.get("location")).toBeNull();
  }
});

it.each([
  ["keeps", "a passing conflict", 409, "concurrency_conflict", undefined],
  ["drops", "the person's own code", 409, undefined, ""],
  ["keeps", "an outage", 503, undefined, undefined],
])("%s the referral code after %s", async (_, _case, status, kind, cookie) => {
  vi.mocked(hasSessionCookie).mockReturnValueOnce(true);
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );
  vi.mocked(claimCmoReferral).mockResolvedValueOnce({
    error: { kind },
    response: new Response(null, { status }),
  } as Awaited<ReturnType<typeof claimCmoReferral>>);

  const response = await proxy(
    new NextRequest("https://app.cmo.xyz/", {
      headers: { cookie: "cmo_ref=cmo_1234" },
    }),
  );

  expect(claimCmoReferral).toHaveBeenCalled();
  expect(response.cookies.get("cmo_ref")?.value).toBe(cookie);
});

const BRANCH_ALIAS = "https://cmo-app-git-sok-1-fix.preview.cmo.xyz";

it("moves a preview's deployment URL to its branch alias, where sign in lands", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  cmo.baseURL = BRANCH_ALIAS;

  const response = await proxy(
    new NextRequest("https://cmo-app-abc123.preview.cmo.xyz/signin?ref=mail"),
  );

  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe(
    `${BRANCH_ALIAS}/signin?ref=mail`,
  );
  expect(renewSession).not.toHaveBeenCalled();
});

it("keeps a protocol-relative path on the branch alias", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  cmo.baseURL = BRANCH_ALIAS;

  const response = await proxy(
    new NextRequest("https://cmo-app-abc123.preview.cmo.xyz//evil.example/x"),
  );

  expect(response.status).toBe(308);
  expect(response.headers.get("location")).toBe(
    `${BRANCH_ALIAS}//evil.example/x`,
  );
  expect(renewSession).not.toHaveBeenCalled();
});

it.each([
  ["a preview on its branch alias", "preview", `${BRANCH_ALIAS}/`],
  // Behind a local proxy, Next.js sees its own host, not CMO's origin.
  ["local development", undefined, "http://cmo-internal:3100/"],
  ["production", "production", "https://cmo-app.vercel.app/"],
])("keeps the host for %s", async (_case, vercelEnv, url) => {
  vi.stubEnv("VERCEL_ENV", vercelEnv);
  if (vercelEnv === "preview") cmo.baseURL = BRANCH_ALIAS;
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 204 }),
  );

  const response = await proxy(new NextRequest(url));

  expect(response.headers.has("location")).toBe(false);
  expect(renewSession).toHaveBeenCalledOnce();
});

it("leaves Better Auth's routes, including the OAuth callback, on their host", () => {
  expect(
    unstable_doesMiddlewareMatch({
      config,
      nextConfig: {},
      url: "/api/auth/callback/sokosumi",
    }),
  ).toBe(false);
});

it("skips renewal on the signed-out unsubscribe pages only", () => {
  const matches = (url: string) =>
    unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });
  expect(matches("/unsubscribe")).toBe(false);
  expect(matches("/unsubscribe/undone")).toBe(false);
  expect(matches("/unsubscribed-elsewhere")).toBe(true);
});

it("returns Core outages without rendering the page or losing rotated cookies", async () => {
  const cookies = [
    "__Secure-cmo.account_data.0=first; HttpOnly; Secure; Path=/",
    "__Secure-cmo.account_data.1=second; HttpOnly; Secure; Path=/",
  ];
  const headers = new Headers();
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  vi.mocked(renewSession).mockResolvedValue(
    new Response(null, { status: 503, headers }),
  );

  const response = await proxy(new NextRequest("https://app.cmo.xyz/"));

  expect(response.status).toBe(503);
  expect(response.headers.getSetCookie()).toEqual(cookies);
  expect(response.headers.has("location")).toBe(false);
  expect(response.headers.has("x-middleware-next")).toBe(false);
});

// Renewal's caching does not depend on the path, so one page stands for all.
it("keeps renewal redirects and outages uncached", async () => {
  const cookie =
    "__Secure-cmo.account_data=rotated; Expires=Wed, 21 Oct 2026 07:28:00 GMT; HttpOnly; Secure; SameSite=Lax; Path=/";
  for (const status of [204, 503]) {
    vi.mocked(renewSession).mockResolvedValue(
      new Response(null, {
        status,
        headers: { "set-cookie": cookie },
      }),
    );

    const response = await proxy(new NextRequest("https://app.cmo.xyz/"));

    expect(response.status).toBe(status === 503 ? 503 : 307);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([cookie]);
  }
});

it.each([
  ["/", "/?error=signed_out"],
  ["/?error=state_mismatch", "/?error=signed_out"],
  // A link still starts sign in; the route ignores the reason.
  ["/signin", "/signin?error=signed_out"],
])(
  "names the reason when renewal signs the person out on %s",
  async (path, target) => {
    const cleared = "__Secure-cmo.session_token=; Max-Age=0; Path=/";
    vi.mocked(renewSession).mockResolvedValue(
      new Response(null, { status: 401, headers: { "set-cookie": cleared } }),
    );

    const response = await proxy(new NextRequest(`https://app.cmo.xyz${path}`));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `https://app.cmo.xyz${target}`,
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual([cleared]);
  },
);

it.each([
  ["purpose", "prefetch"],
  ["next-router-prefetch", "1"],
  ["next-router-segment-prefetch", "/_tree"],
  ["sec-purpose", "prefetch;prerender"],
])("skips renewal for speculative requests carrying %s", (name, value) => {
  expect(
    unstable_doesMiddlewareMatch({
      config,
      nextConfig: {},
      url: "/signup",
      headers: { [name]: value },
    }),
  ).toBe(false);
  expect(
    unstable_doesMiddlewareMatch({
      config,
      nextConfig: {},
      url: "/signup",
      headers: {},
    }),
  ).toBe(true);
});
