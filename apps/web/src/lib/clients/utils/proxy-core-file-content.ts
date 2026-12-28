import { type NextRequest, NextResponse } from "next/server";
import { readRouteSession } from "@/lib/auth/route-session";
import { buildCoreChatProxyHeaders } from "@/lib/clients/utils/build-core-chat-proxy-headers";
import { getServerCoreApiBaseUrl } from "@/lib/clients/utils/core-api-base-url";
/** Session-checked, streaming bytes for canonical Drive and job content routes. */
export async function proxyCoreFileContent(
  request: NextRequest,
  corePath: string,
) {
  const sessionRead = await readRouteSession();
  if (sessionRead.status === "signedOut") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (sessionRead.status === "unavailable") {
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }

  const base = getServerCoreApiBaseUrl().replace(/\/$/, "");
  try {
    const headers = buildCoreChatProxyHeaders(request.headers);
    // A `<video>` seeks with byte ranges, and Safari plays nothing without them.
    const range = request.headers.get("range");
    if (range) headers.set("range", range);

    const upstream = await fetch(`${base}${corePath}`, {
      headers,
      cache: "no-store",
      redirect: "manual",
    });

    // Core hands a large file over as a short-lived signed address; the
    // browser fetches it directly rather than through this function.
    const location = upstream.headers.get("location");
    if (upstream.status === 302 && location) {
      return NextResponse.redirect(location, {
        status: 302,
        headers: { "cache-control": "private, no-store" },
      });
    }

    if (upstream.status === 416) {
      const contentRange = upstream.headers.get("content-range");
      return new NextResponse(null, {
        status: 416,
        headers: {
          "accept-ranges": "bytes",
          ...(contentRange ? { "content-range": contentRange } : {}),
        },
      });
    }

    if (!upstream.ok || !upstream.body) {
      // 503 passes through as itself, and 429 as 503: the file is not gone,
      // it is temporarily unreadable, and a caller should retry. Everything else
      // collapses to 404 rather than describing Core's internals.
      if (upstream.status === 503 || upstream.status === 429) {
        return NextResponse.json(
          { error: "Unavailable" },
          { status: 503, headers: { "Retry-After": "30" } },
        );
      }
      return NextResponse.json(
        { error: "Not found" },
        { status: upstream.status === 401 ? 401 : 404 },
      );
    }

    const header = (name: string) => upstream.headers.get(name);
    const passThrough = [
      "etag",
      "content-length",
      "content-range",
      "accept-ranges",
      "content-disposition",
    ]
      .map((name) => [name, header(name)] as const)
      .filter((entry): entry is readonly [string, string] => entry[1] !== null);

    return new NextResponse(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers: {
        ...Object.fromEntries(passThrough),
        "content-type": header("content-type") ?? "application/octet-stream",
        // Mirror Core's policy rather than inventing a laxer one: the bytes
        // are stable, permission to read them is not, so every reuse
        // revalidates through the route that checks access.
        "cache-control": "private, no-cache",
        // Carried through deliberately. These are what keep user-supplied
        // bytes from executing as a same-origin document on *this* origin,
        // which is the one the session cookie belongs to.
        "x-content-type-options": "nosniff",
        "content-security-policy":
          header("content-security-policy") ?? "sandbox; default-src 'none'",
      },
    });
  } catch (error) {
    console.error("Failed to stream file content", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}
