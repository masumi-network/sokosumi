import type { McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import { loadFont } from "./font.ts";
import { mountApp } from "./mount-app.tsx";
import { Shell, type ShellProps } from "./Shell.tsx";
import "./styles.css";

/**
 * A view's entry point: one App per view, rendered into `#root`.
 * `displayModes` are the modes the view supports, such as fullscreen.
 */
export function mountView<T>(
  id: string,
  {
    displayModes,
    ...props
  }: Omit<ShellProps<T>, "app" | "transport"> & {
    displayModes?: McpUiDisplayMode[];
  },
): void {
  mountApp({
    name: `sokosumi-${id}`,
    displayModes,
    loadFonts: loadFont,
    render: (app) => <Shell app={app} {...props} />,
  });
}
