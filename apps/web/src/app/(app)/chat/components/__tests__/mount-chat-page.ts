import type { Root } from "react-dom/client";
import { onTestFinished } from "vitest";

export function mountChatPage(render: () => Root) {
  const host = document.createElement("div");
  host.id = "fixture";
  document.body.append(host);
  let root: Root | undefined;
  onTestFinished(() => {
    root?.unmount();
    host.remove();
  });
  root = render();
}
