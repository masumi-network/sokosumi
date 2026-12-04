import { OpenAPIHono, type RouteConfig, z } from "@hono/zod-openapi";

import { formatZodErrorMessage, unprocessableEntity } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import {
  previewTimingProbeEnabled,
  timeProbeMiddleware,
  timeProbeStage,
} from "@/lib/middleware-timing-probe";
import { type AuthVariables, authMiddleware } from "@/middleware/auth";
import { coworkerContextMiddleware } from "@/middleware/coworker-context";
import {
  requireMainnetOnlyFeatureForMethods,
  requireMainnetOnlyFeatureMiddleware,
} from "@/middleware/mainnet-only-feature";
import {
  type NetworkScopeVariables,
  networkScopeMiddleware,
} from "@/middleware/network-scope";
import { organizationContextMiddleware } from "@/middleware/organization";
import { organizationProductSeatMiddleware } from "@/middleware/organization-product-seat";
import {
  type WorkspaceVariables,
  workspaceMiddleware,
} from "@/middleware/workspace";

/**
 * Global hook for OpenAPI validation errors
 * Converts ZodErrors to HTTPExceptions that our error handler can process
 */
export function defaultValidationHook(result: {
  success: boolean;
  error?: z.ZodError;
}) {
  if (!result.success && result.error) {
    throw unprocessableEntity(formatZodErrorMessage(result.error));
  }
}

/**
 * A path rule for gating specific operations on a mixed router as Mainnet-only.
 * Pass a Hono path pattern (e.g. `"/:id/competitors/*"`) to gate every method,
 * or `{ path, methods }` to gate only named HTTP methods.
 */
export type MainnetOnlyRouteRule =
  | string
  | { readonly path: string; readonly methods: readonly string[] };

/**
 * Options for OpenAPIHonoWithAuth constructor
 */
export interface OpenAPIHonoWithAuthOptions {
  /**
   * Whether to include the workspace context middleware.
   * Defaults to false. Set to true for routers that need workspace-scoped reads.
   */
  includeWorkspaceContext?: boolean;
  /**
   * Human org members need an assigned Seat to use this router.
   * Personal workspace and coworker actors skip the gate. A sokoBot
   * skips only when organizationId is absent; an org-scoped bot is
   * checked against the owner's userId and can 403.
   */
  requireOrganizationProductSeat?: boolean;
  /**
   * Refuse Preprod requests immediately after authentication with 422
   * `mainnet_only_feature`, before organization, Network-scope, workspace, or
   * seat queries run. Pass `true` to gate the entire router, or a list of path
   * rules for a mixed router.
   */
  mainnetOnly?: boolean | readonly MainnetOnlyRouteRule[];
}

export type EnvVariables = {
  Variables: AuthVariables & NetworkScopeVariables & WorkspaceVariables;
};

/**
 * Nested remount under an already-authed parent. Validation hook only.
 * Does not run auth, Network scope, coworker, organization, workspace, or seat
 * middleware; the parent's `networkScope` is the request's.
 *
 * Nesting `OpenAPIHonoWithAuth` re-runs bearer/session auth and, with the
 * default `includeWorkspaceContext: false`, writes `workspaceContext: null`
 * over a parent that already resolved workspace.
 */
export function createNestedOpenAPIHono() {
  return new OpenAPIHono<EnvVariables>({
    defaultHook: defaultValidationHook,
  });
}

/**
 * Type-safe OpenAPIHono class with AuthContext in Variables
 * Use this for OpenAPI routes that require authentication
 *
 * Auth middleware is automatically applied - all routes are protected
 * Coworker context middleware runs after auth to attach optional workspace scope from headers.
 * Organization context middleware verifies session membership, or sets organizationId from X-Organization-Slug
 * Network scope middleware runs after those and sets `networkScope` for the Network the request names; a nested instance keeps the parent's.
 * For mixed public/private routes, use standard OpenAPIHono class instead.
 * For nested remounts under this class, use `createNestedOpenAPIHono`.
 *
 * @example
 * const app = new OpenAPIHonoWithAuth();
 * // authMiddleware and organizationContextMiddleware are already applied
 */
export class OpenAPIHonoWithAuth<
  ExtraVariables extends object = {},
> extends OpenAPIHono<{
  Variables: EnvVariables["Variables"] & ExtraVariables;
}> {
  constructor(options: OpenAPIHonoWithAuthOptions = {}) {
    const {
      includeWorkspaceContext = false,
      requireOrganizationProductSeat = false,
      mainnetOnly = false,
    } = options;

    super({
      defaultHook: defaultValidationHook,
    });

    this.use(timeProbeMiddleware("auth", authMiddleware));
    if (mainnetOnly === true) {
      this.use(
        timeProbeMiddleware(
          "mainnet-guard",
          requireMainnetOnlyFeatureMiddleware,
        ),
      );
    } else if (mainnetOnly) {
      for (const rule of mainnetOnly) {
        if (typeof rule === "string") {
          this.use(
            rule,
            timeProbeMiddleware(
              "mainnet-guard",
              requireMainnetOnlyFeatureMiddleware,
            ),
          );
        } else {
          this.use(
            rule.path,
            timeProbeMiddleware(
              "mainnet-guard",
              requireMainnetOnlyFeatureForMethods(rule.methods),
            ),
          );
        }
      }
    }
    this.use(
      timeProbeMiddleware("coworker-context", coworkerContextMiddleware),
    );
    this.use(
      timeProbeMiddleware("organization", organizationContextMiddleware),
    );
    // After the Organization of the request is known: Preprod access depends on it.
    this.use(timeProbeMiddleware("network-scope", networkScopeMiddleware));
    this.use(
      timeProbeMiddleware(
        "workspace",
        workspaceMiddleware(includeWorkspaceContext),
      ),
    );
    if (requireOrganizationProductSeat) {
      this.use(
        timeProbeMiddleware("product-seat", organizationProductSeatMiddleware),
      );
    }
    if (previewTimingProbeEnabled) {
      this.use((_c, next) => timeProbeStage("handler", next));
    }
  }
}

const ORGANIZATION_SLUG_PARAMETER = {
  $ref: "#/components/parameters/OrganizationSlug",
} as const;

const COWORKER_CONTEXT_HEADER_PARAMETERS = [
  ORGANIZATION_SLUG_PARAMETER,
  { $ref: "#/components/parameters/ContextUserId" },
  { $ref: "#/components/parameters/ContextOrganizationId" },
] as const;

function withHeaderParameters<T extends RouteConfig>(
  route: T,
  parameters: ReadonlyArray<{ readonly $ref: string }>,
): T {
  return {
    ...route,
    parameters: [...(route.parameters ?? []), ...parameters],
  } as T;
}

/**
 * Optional `X-Organization-Slug` only. Use when the route does not accept
 * coworker `X-Context-*` authentication.
 */
export function withOrganizationSlugHeaderParameter<T extends RouteConfig>(
  route: T,
): T {
  return withHeaderParameters(route, [ORGANIZATION_SLUG_PARAMETER]);
}

/**
 * Organization slug plus coworker workspace context headers, and the 400 those
 * headers can produce when the route declares none of its own.
 * Use only when the handler accepts coworker auth with
 * `X-Context-User-Id` / optional `X-Context-Organization-Id`.
 */
export function withCoworkerContextHeaderParameters<T extends RouteConfig>(
  route: T,
): T {
  const withHeaders = withHeaderParameters(
    route,
    COWORKER_CONTEXT_HEADER_PARAMETERS,
  );
  return {
    ...withHeaders,
    responses: {
      400: jsonErrorResponse(
        "Bad Request - invalid coworker context headers, or `context_organization_required`: the context user has no personal workspace, so send `X-Context-Organization-Id`",
      ),
      ...withHeaders.responses,
    },
  } as T;
}
