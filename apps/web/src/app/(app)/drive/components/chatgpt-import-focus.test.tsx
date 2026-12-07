import { describe, expect, it } from "vitest";

import { focusChatgptImportReturn } from "./chatgpt-import-focus";

describe("focusChatgptImportReturn", () => {
  function setup(openerDisabled: boolean) {
    document.body.innerHTML = `
      <div id="header">
        <button role="tab" aria-selected="false">Recents</button>
        <button role="tab" aria-selected="true">Workspace</button>
      </div>
      <button id="upload" ${openerDisabled ? "disabled" : ""}>Upload</button>`;
    return {
      opener: document.getElementById("upload") as HTMLButtonElement,
      header: document.getElementById("header"),
    };
  }

  it("focuses the menu button that opened the import after Cancel", () => {
    const { opener, header } = setup(false);
    focusChatgptImportReturn(opener, header);
    expect(document.activeElement).toBe(opener);
  });

  it("focuses the selected view tab after Import, while Upload is busy", () => {
    const { opener, header } = setup(true);
    focusChatgptImportReturn(opener, header);
    expect(document.activeElement).toHaveTextContent("Workspace");
  });
});
