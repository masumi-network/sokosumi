import { ViewPlugin } from "@codemirror/view";

/**
 * Hands the editor's last text to `keep` as it closes, so a save that runs
 * after the page has moved on (a chip click, Back) sends what was typed.
 */
export const textOnClose = (keep: (text: string) => void) =>
  ViewPlugin.define((view) => ({
    destroy: () => keep(view.state.sliceDoc()),
  }));
