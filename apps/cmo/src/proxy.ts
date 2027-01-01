import {
  claimCmoReferral,
  listCmoCusos,
  redeemCmoVipInvite,
} from "@sokosumi/core-client";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { type NextRequest, NextResponse } from "next/server";

import { getAuth, hasSessionCookie, renewSession } from "./lib/auth";
import { asSignedInPersonInPage } from "./lib/core";
import { LAST_CUSO_COOKIE, lastCusoCookie } from "./lib/last-cuso";
import { isLinkPreviewBot, linkPreviewPage } from "./lib/link-preview";
import {
  OPEN_POST_COOKIE,
  openPostCookie,
  openPostPath,
  openPostValue,
} from "./lib/open-post";
import { CMO_SIGN_IN_ERROR } from "./lib/sign-in-errors";
import { SIGNED_OUT_COOKIE } from "./lib/signed-out";
import { viewFromPath } from "./lib/views";
import {
  parseReferralCode,
  parseVipToken,
  REFERRAL_COOKIE,
  VIP_INVITE_COOKIE,
} from "./lib/vip-invite";

/**
 * Renews Sokosumi access before a page renders. When renewal changes the
 * cookies (a silent refresh, or a sign out after a failed one), the browser
 * reloads the page with them, so the page always renders the current state.
 */
export async function proxy(request: NextRequest) {
  if (
    request.method === "GET" &&
    isLinkPreviewBot(request.headers.get("user-agent"))
  ) {
    return new NextResponse(linkPreviewPage(request.nextUrl.href), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
  const auth = getAuth();
  // A preview's sign in returns to its branch alias, so a flow started on
  // the deployment URL would lose its state cookie. Only on previews: there
  // Vercel passes the real host, while a local proxy shows Next its own.
  if (process.env.VERCEL_ENV === "preview") {
    const base = new URL(auth.options.baseURL);
    if (request.nextUrl.host !== base.host) {
      // Swap the host instead of resolving the path against it: a path like
      // `//elsewhere` would resolve to another host.
      const target = new URL(request.nextUrl.href);
      target.protocol = base.protocol;
      target.host = base.host;
      return NextResponse.redirect(target, 308);
    }
  }

  const renewal = await renewSession(auth, request);
  // Renewal redirects and outages belong to one visitor; never cache them.
  const headers = new Headers(renewal.headers);
  headers.set("cache-control", "no-store");
  if (renewal.status === 503) {
    return new NextResponse("CMO is temporarily unavailable. Try again.", {
      status: 503,
      headers,
    });
  }
  const cookies = renewal.headers.getSetCookie();
  if (cookies.length === 0) {
    const signedIn = hasSessionCookie(auth, request);
    const response = NextResponse.next();
    if (signedIn && request.cookies.has(SIGNED_OUT_COOKIE)) {
      response.cookies.delete(SIGNED_OUT_COOKIE);
    }
    let justInvited = false;
    const vipToken = parseVipToken(
      request.cookies.get(VIP_INVITE_COOKIE)?.value,
    );
    if (signedIn && request.cookies.has(VIP_INVITE_COOKIE)) {
      if (!vipToken) {
        response.cookies.delete(VIP_INVITE_COOKIE);
      } else {
        const redeemed = await asSignedInPersonInPage(request.headers)
          .then((person) =>
            redeemCmoVipInvite({ ...person, body: { token: vipToken } }),
          )
          .catch(() => undefined);
        justInvited = redeemed?.data?.data.alreadyClaimed === false;
        const status = redeemed?.response?.status;
        if (
          status !== undefined &&
          (status < 500 || status === 404 || status === 409)
        ) {
          response.cookies.delete(VIP_INVITE_COOKIE);
        }
      }
    }
    const referralCode = parseReferralCode(
      request.cookies.get(REFERRAL_COOKIE)?.value,
    );
    if (signedIn && request.cookies.has(REFERRAL_COOKIE)) {
      const clearReferralCookie = () => {
        response.cookies.delete(REFERRAL_COOKIE);
        if (/(^|\.)cmo\.xyz$/i.test(request.nextUrl.hostname)) {
          response.cookies.set({
            name: REFERRAL_COOKIE,
            value: "",
            path: "/",
            domain: ".cmo.xyz",
            maxAge: 0,
          });
        }
      };
      if (!referralCode) {
        clearReferralCookie();
      } else {
        const claimed = await asSignedInPersonInPage(request.headers)
          .then((person) =>
            claimCmoReferral({ ...person, body: { code: referralCode } }),
          )
          .catch(() => undefined);
        const status = claimed?.response?.status;
        // Kept after a passing conflict, so the next page claims it again.
        if (
          status !== undefined &&
          status < 500 &&
          claimed?.error?.kind !== CORE_API_ERROR_KINDS.CONCURRENCY_CONFLICT
        ) {
          clearReferralCookie();
        }
      }
    }
    // An address that names a Cuso's Project (the picker, a shared link, a
    // provider callback) opens him; this device opens him next time too.
    // Pages render as Server Components, which cannot set cookies.
    // Validate a new choice before replacing the last opened Cuso.
    const { pathname, searchParams } = request.nextUrl;
    const project = searchParams.get("project");
    // Claiming an invite opens the hire form, also for a person who already
    // works with a Cuso. Only the first claim: a reopened invite link opens
    // the Cuso they hired with it.
    if (justInvited && pathname === "/" && !project) {
      const target = request.nextUrl.clone();
      target.searchParams.set("hire", "1");
      target.searchParams.set("invited", "1");
      const toHire = NextResponse.redirect(target, { headers });
      for (const cookie of response.cookies.getAll())
        toHire.cookies.set(cookie);
      return toHire;
    }
    // A post link opened signed out opens its post after sign in, which
    // starts over at `/`.
    if (pathname === "/") {
      const keep = signedIn ? null : openPostValue(searchParams);
      if (keep) response.cookies.set(...openPostCookie(keep));
      if (signedIn && request.cookies.has(OPEN_POST_COOKIE)) {
        response.cookies.delete(OPEN_POST_COOKIE);
        const kept = searchParams.has("post")
          ? null
          : openPostPath(request.cookies.get(OPEN_POST_COOKIE)?.value);
        if (kept) {
          const target = new URL(kept, request.nextUrl);
          if (searchParams.has("signed_in"))
            target.searchParams.set("signed_in", "1");
          const toPost = NextResponse.redirect(target, { headers });
          for (const cookie of response.cookies.getAll())
            toPost.cookies.set(cookie);
          return toPost;
        }
      }
    }
    if (
      signedIn &&
      project &&
      viewFromPath(pathname) &&
      !searchParams.has("hire") &&
      !searchParams.has("cusos") &&
      project !== request.cookies.get(LAST_CUSO_COOKIE)?.value
    ) {
      const cusos = await asSignedInPersonInPage(request.headers)
        .then((person) => listCmoCusos(person))
        .catch(() => undefined);
      if (cusos?.data?.data.cusos.some((cuso) => cuso.projectId === project)) {
        response.cookies.set(...lastCusoCookie(project));
      }
    }
    return response;
  }

  const target = request.nextUrl.clone();
  // CMO ended the session (a ban, a revoked token, a failed refresh).
  if (renewal.status === 401) {
    target.searchParams.set("error", CMO_SIGN_IN_ERROR.signedOut);
  }
  return NextResponse.redirect(target, { headers });
}

export const config = {
  matcher: [
    {
      // Files in public/ (icons, logo, mascot), public /share/ links and the
      // signed-out unsubscribe page skip renewal.
      source: "/((?!api/|_next/|share/|unsubscribe(?:/|$)|.*\\.[a-z0-9]+$).*)",
      // Server actions sign in and out themselves. Prefetch must not rotate
      // the refresh token. Next strips these headers before proxy() runs, so
      // only the matcher can see them. Next reads the matcher as a literal,
      // so `sokosumiSignInRedirect` in `lib/auth.ts` repeats the prefetch
      // headers; change both together.
      missing: [
        { type: "header", key: "next-action" },
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "next-router-segment-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
        { type: "header", key: "sec-purpose", value: "prefetch.*" },
      ],
    },
  ],
};
