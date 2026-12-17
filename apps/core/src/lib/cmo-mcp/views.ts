import {
  type CallToolResult,
  type McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import { CMO_MCP_UI, type CmoUiId } from "@sokosumi/mcp-ui";
import { getEnv } from "@/config/env";
import { UI_EXTENSION, UI_MIME_TYPE } from "@/lib/sokosumi-mcp/ui-tools";

/**
 * CMO.xyz's MCP Apps views (ADR 0083 on CMO's own server, ADR 0088): single
 * file HTML from `@sokosumi/mcp-ui`'s `CMO_MCP_UI`, under `ui://cmo/`, so
 * nothing names Sokosumi. A view only renders a show tool's result; it adds
 * no operation.
 */

const VIEW_URI = /^ui:\/\/cmo\/([^/.]+)\.[0-9a-f]{8}\.html$/;

/** The view id in `ui://cmo/<id>.<hash8>.html`, whatever the hash: an older conversation keeps its URI. */
export function cmoViewIdOf(uri: string): CmoUiId | undefined {
  const id = VIEW_URI.exec(uri)?.[1];
  return id && Object.hasOwn(CMO_MCP_UI, id) ? (id as CmoUiId) : undefined;
}

/** Advertises MCP Apps and serves every CMO view as a `ui://cmo/` resource. */
export function attachCmoViews(mcp: McpServer): void {
  mcp.server.registerCapabilities({ extensions: { [UI_EXTENSION]: {} } });
  mcp.registerResource(
    "cmo-views",
    new ResourceTemplate("ui://cmo/{file}", {
      list: () => ({
        resources: Object.entries(CMO_MCP_UI).map(([id, view]) => ({
          uri: view.uri,
          name: id,
          mimeType: UI_MIME_TYPE,
        })),
      }),
    }),
    { mimeType: UI_MIME_TYPE },
    (uri) => {
      const id = cmoViewIdOf(uri.href);
      if (!id) {
        throw new ResourceNotFoundError(uri.href, `Unknown view: ${uri.href}`);
      }
      return {
        contents: [
          { uri: uri.href, mimeType: UI_MIME_TYPE, text: CMO_MCP_UI[id].html },
        ],
      };
    },
  );
}

/** The tool definition's link to a view, for `registerTool`'s `_meta`. */
export function cmoViewMeta(id: CmoUiId) {
  return { ui: { resourceUri: CMO_MCP_UI[id].uri } };
}

/**
 * A show tool's result: its data twin's exact result, plus the view and the
 * one base the view may open links under (app.cmo.xyz).
 */
export function withCmoView(
  result: CallToolResult,
  id: CmoUiId,
): CallToolResult {
  if (result.isError) return result;
  return {
    ...result,
    _meta: {
      ...result._meta,
      ...cmoViewMeta(id),
      cmo: { webBaseUrl: getEnv().CMO_APP_BASE_URL.replace(/\/+$/, "") },
    },
  };
}
