import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { textOnClose } from "./text-on-close";

it("hands over the text typed last when the editor closes", () => {
  const keep = vi.fn();
  const view = new EditorView({
    parent: document.body.appendChild(document.createElement("div")),
    state: EditorState.create({ doc: "old", extensions: textOnClose(keep) }),
  });
  view.dispatch({ changes: { from: 3, insert: " and new" } });
  expect(keep).not.toHaveBeenCalled();
  view.destroy();
  expect(keep).toHaveBeenCalledWith("old and new");
});
