import { createHash } from "node:crypto";
import path from "node:path";

export function authStatePath(artifacts, web, email) {
  const url = new URL(web);
  const origin = encodeURIComponent(url.origin);
  const account = createHash("sha256")
    .update(JSON.stringify([url.origin, email.toLowerCase()]))
    .digest("hex");
  return path.join(artifacts, "state", `auth-${origin}-${account}.json`);
}

export function journeyUrl(web, route) {
  const target = new URL(route, web);
  if (!route.startsWith("/") || target.origin !== new URL(web).origin) {
    throw new Error("Journey path must be on the configured Web origin");
  }
  return target.href;
}
