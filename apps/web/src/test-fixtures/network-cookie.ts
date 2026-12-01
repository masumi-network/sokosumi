import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies";
import {
  formatNetworkChoice,
  NETWORK_COOKIE_NAME,
} from "@/lib/network/network-choice";

/**
 * The `name=value` pair the framework's own serializer writes for a Network
 * choice, as a browser sends it back: the exact bytes, never hand-written.
 */
export function serializedNetworkCookie(workspaceId: string): string {
  const headers = new Headers();
  new ResponseCookies(headers).set({
    name: NETWORK_COOKIE_NAME,
    value: formatNetworkChoice(workspaceId),
    sameSite: "lax",
    path: "/",
    httpOnly: false,
    secure: false,
  });
  return (headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}
