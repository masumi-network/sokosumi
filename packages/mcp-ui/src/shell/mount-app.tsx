import { App, type McpUiDisplayMode } from "@modelcontextprotocol/ext-apps";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { applyHostTheme } from "./use-view-connection.ts";

/**
 * Renders a view's App into `#root`, for any brand: `name` is what the view
 * tells the host it is (`sokosumi-<id>`, `cmo-<id>`), `loadFonts` adds the
 * brand's embedded fonts, and `render` draws the brand's shell around the App.
 * `displayModes` are the modes the view supports, such as fullscreen.
 */
export function mountApp({
  name,
  displayModes,
  loadFonts,
  render,
}: {
  name: string;
  displayModes?: McpUiDisplayMode[];
  loadFonts: () => void;
  render: (app: App) => ReactNode;
}): void {
  const container = document.getElementById("root");
  if (!container) throw new Error(`View ${name} has no #root element`);
  applyHostTheme({});
  loadFonts();
  const app = new App(
    { name, version: "1.0.0" },
    { availableDisplayModes: displayModes },
  );
  createRoot(container).render(render(app));
}
