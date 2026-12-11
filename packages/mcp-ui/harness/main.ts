/**
 * A stand-in MCP Apps host: loads a built view into a sandboxed iframe, the
 * way Claude and ChatGPT do, and feeds it a fixture tool result.
 *
 *   pnpm --filter @sokosumi/mcp-ui build && pnpm --filter @sokosumi/mcp-ui harness
 *   http://localhost:5173/?view=tasks-board&fixture=default&theme=dark
 *
 * `&styles=fixed` sends host style variables in fixed colours, and
 * `&styles=light-dark` in `light-dark()`; views ignore both (ADR 0083).
 * `&retheme` switches the theme with a theme-only host-context change, as
 * some hosts do. Every view runs under the spec's default CSP.
 */
import {
  AppBridge,
  type McpUiHostContext,
  type McpUiStyles,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import { FIXTURES } from "./fixtures.ts";

const builtViews = import.meta.glob<string>("../dist/views/*.html", {
  query: "?raw",
  import: "default",
});

const params = new URLSearchParams(location.search);
const viewId = params.get("view") ?? "tasks-board";
const fixtureName = params.get("fixture") ?? "default";
const theme = params.get("theme") === "dark" ? "dark" : "light";
const STYLES: Record<string, McpUiStyles> = {
  fixed: {
    "--color-background-primary": "#ffffff",
    "--color-text-primary": "#171717",
  } as McpUiStyles,
  "light-dark": {
    "--color-background-primary": "light-dark(#ffffff, #0c0c0c)",
    "--color-text-primary": "light-dark(#171717, #fafafa)",
  } as McpUiStyles,
};
const styles = STYLES[params.get("styles") ?? ""];

/**
 * What a host MUST apply to a view that declares no `csp` (SEP-1865): no
 * `font-src`, so no font may load from a URL, `data:` included.
 */
const DEFAULT_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' data:",
  "object-src 'none'",
  "connect-src 'none'",
].join("; ");
const log = document.getElementById("log");

function record(line: string) {
  const item = document.createElement("li");
  item.textContent = line;
  log?.append(item);
}

async function main() {
  const loadView = builtViews[`../dist/views/${viewId}.html`];
  const fixture = FIXTURES[viewId]?.[fixtureName];
  if (!loadView || !fixture) {
    record(
      `No built view "${viewId}" or fixture "${fixtureName}". Run the build first.`,
    );
    return;
  }
  document.documentElement.dataset.theme = theme;

  const iframe = document.createElement("iframe");
  iframe.title = `${viewId} view`;
  // No allow-same-origin: the view runs in an opaque origin, as in real hosts.
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.srcdoc = (await loadView()).replace(
    "<head>",
    `<head><meta http-equiv="Content-Security-Policy" content="${DEFAULT_CSP}">`,
  );
  document.body.prepend(iframe);
  if (!iframe.contentWindow) throw new Error("The iframe has no window");

  let hostContext: McpUiHostContext = {
    theme,
    ...(styles && { styles: { variables: styles } }),
    locale: "en-US",
    timeZone: "Europe/Berlin",
    platform: "web",
    displayMode: "inline",
    availableDisplayModes: ["inline", "fullscreen"],
    ...fixture.host,
  };
  const bridge = new AppBridge(
    null,
    { name: "sokosumi-harness", version: "1.0.0" },
    {
      openLinks: {},
      ...(fixture.calls !== false && { serverTools: {} }),
      updateModelContext: { text: {} },
      message: { text: {} },
    },
    { hostContext },
  );
  bridge.onsizechange = ({ height }) => {
    if (height === undefined) return;
    iframe.style.height = `${height}px`;
    iframe.dataset.sized = "true";
  };
  bridge.onopenlink = async ({ url }) => {
    record(`ui/open-link ${url}`);
    return {};
  };
  bridge.onrequestdisplaymode = async ({ mode }) => {
    record(`ui/request-display-mode ${mode}`);
    hostContext = { ...hostContext, displayMode: mode };
    bridge.setHostContext(hostContext);
    return { mode };
  };
  bridge.onupdatemodelcontext = async ({ content }) => {
    record(`ui/update-model-context ${JSON.stringify(content)}`);
    return {};
  };
  bridge.onmessage = async ({ content }) => {
    record(`ui/message ${JSON.stringify(content)}`);
    return {};
  };
  // The host runs the tool on the server; here it answers from the fixture.
  bridge.oncalltool = async ({ name, arguments: args }) => {
    record(`tools/call ${name} ${JSON.stringify(args)}`);
    const answer = (fixture.calls || {})[name] ?? fixture.result;
    if (answer === "pending") return new Promise<never>(() => {});
    if (answer === "fail" || !answer) throw new Error(`Unknown tool: ${name}`);
    return answer;
  };
  bridge.oninitialized = async () => {
    record(`ui/initialize ${viewId} / ${fixtureName} / ${theme}`);
    if (fixture.input) await bridge.sendToolInput({ arguments: fixture.input });
    if (fixture.result) await bridge.sendToolResult(fixture.result);
    if (fixture.cancelled)
      await bridge.sendToolCancelled({ reason: "harness" });
    if (params.has("retheme")) {
      const next = theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      hostContext = { ...hostContext, theme: next };
      await bridge.sendHostContextChange({ theme: next });
      record(`host-context-changed theme=${next} only`);
    }
  };
  await bridge.connect(
    new PostMessageTransport(iframe.contentWindow, iframe.contentWindow),
  );
}

main().catch((error: unknown) => record(String(error)));
