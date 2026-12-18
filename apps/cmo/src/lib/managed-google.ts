import type {
  CmoManagedGoogleAction,
  CmoManagedGoogleState,
} from "@sokosumi/core-client";

export type ManagedGoogleState = CmoManagedGoogleState;
export type ManagedGoogleAction =
  | Exclude<CmoManagedGoogleAction, { action: "checkout" }>
  | Omit<Extract<CmoManagedGoogleAction, { action: "checkout" }>, "returnUrl">;
export type ManagedGoogleAds = (
  action: ManagedGoogleAction,
) => Promise<{ state: ManagedGoogleState | null; error: string | null }>;
