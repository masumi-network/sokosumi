import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import type { AuditChoice, GoogleSource } from "./google-setup";

export function auditCookie(project: string) {
  return `cmo-audit-${encodeURIComponent(project)}`;
}

async function currentUser() {
  const { getAuth } = await import("./auth");
  return (await getAuth().api.getSession({ headers: await headers() }))?.user
    .id;
}

/** Carry an explicit opt-in across Google redirects without putting the decision in the URL. */
export async function rememberAuditChoice(
  project: string,
  provider: GoogleSource,
  from: string,
  nonce: string,
  access: AuditChoice,
) {
  const user = await currentUser();
  if (!user) throw new Error("Please sign in again.");
  (await cookies()).set(
    auditCookie(project),
    JSON.stringify({ user, provider, from, nonce, access }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 900,
    },
  );
}

export async function auditChoice(
  request: NextRequest,
  project: string,
  provider: GoogleSource,
  from: string,
): Promise<AuditChoice | undefined> {
  const nonce = request.nextUrl.searchParams.get("audit");
  const raw = request.cookies.get(auditCookie(project))?.value;
  if (!nonce || !raw) return;
  try {
    const saved = JSON.parse(raw);
    if (
      saved.nonce === nonce &&
      saved.provider === provider &&
      saved.from === from &&
      saved.user &&
      saved.user === (await currentUser()) &&
      (saved.access === "both" || saved.access === "search_console")
    )
      return saved.access;
  } catch {
    // An expired session or malformed intent never authorizes private reads.
  }
}
