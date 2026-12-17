import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import {
  BrandedShell,
  type ShellBrand,
  type ShellProps,
} from "../shell/BrandedShell.tsx";
import { mountApp } from "../shell/mount-app.tsx";
import "./cmo.css";
import { loadCmoFonts } from "./font.ts";
import { type CmoMessageKey, ct } from "./text.ts";
import { CmoButton, CmoSkeleton, CmoState } from "./ui.tsx";

/**
 * CMO.xyz's states, in its look and words. Its server puts the link base
 * under `_meta.cmo.webBaseUrl` (app.cmo.xyz), so nothing names Sokosumi.
 */
export const CMO_BRAND: ShellBrand<CmoMessageKey> = {
  metaKey: "cmo",
  loading: (shape) => <CmoSkeleton shape={shape} label={ct("shell.loading")} />,
  error: () => (
    <CmoState title={ct("shell.error.title")} body={ct("shell.error.body")} />
  ),
  empty: (text = { title: "shell.empty.title", body: "shell.empty.body" }) => (
    <CmoState title={ct(text.title)} body={ct(text.body)} />
  ),
  // A step only the owner takes (ADR 0077): no control here, a link to CMO.
  approval: (open) => (
    <CmoState
      title={ct("shell.approval.title")}
      body={ct("shell.approval.body")}
      action={
        open && (
          <CmoButton primary onClick={open}>
            {ct("shell.approval.open")}
          </CmoButton>
        )
      }
    />
  ),
};

export type CmoShellProps<T> = ShellProps<T, CmoMessageKey>;

/** A CMO view's entry point: one App per view, rendered into `#root`. */
export function mountCmoView<T>(
  id: string,
  {
    displayModes,
    ...props
  }: Omit<CmoShellProps<T>, "app" | "transport"> & {
    displayModes?: McpUiDisplayMode[];
  },
): void {
  mountApp({
    name: `cmo-${id}`,
    displayModes,
    loadFonts: loadCmoFonts,
    render: (app) => <BrandedShell brand={CMO_BRAND} app={app} {...props} />,
  });
}
