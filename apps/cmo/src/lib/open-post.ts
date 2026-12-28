/**
 * A post link (the phone's QR code, the morning email) opened while signed
 * out: sign in starts over at `/`, so the proxy keeps the post here and opens
 * it once the person is signed in.
 */
export const OPEN_POST_COOKIE = "cmo-open-post";

const ID = /^[\w.-]{1,100}$/;
/** Long enough to sign in, short enough not to reopen it days later. */
const OPEN_POST_MAX_AGE = 30 * 60;

/** The cookie's value for a home address that names a post, or null. */
export function openPostValue(params: URLSearchParams): string | null {
  const project = params.get("project");
  const post = params.get("post");
  return project && post && ID.test(project) && ID.test(post)
    ? `${project}:${post}`
    : null;
}

/** The home address a kept value opens, or null for a value CMO did not write. */
export function openPostPath(value: string | undefined): string | null {
  const [project, post, ...rest] = (value ?? "").split(":");
  if (!project || !post || rest.length || !ID.test(project) || !ID.test(post))
    return null;
  return `/?project=${encodeURIComponent(project)}&post=${encodeURIComponent(post)}`;
}

export function openPostCookie(value: string) {
  return [
    OPEN_POST_COOKIE,
    value,
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: OPEN_POST_MAX_AGE,
    },
  ] as const;
}
