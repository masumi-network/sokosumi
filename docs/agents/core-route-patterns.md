# Core route patterns

Required before adding, changing, or removing a Core `/v1` route or a `/sync` cron route; [`apps/core/AGENTS.md`](../../apps/core/AGENTS.md) points here.
Paths are relative to `apps/core/` unless stated otherwise.

## Creating a New Route

A user-facing route also ships on the CLI and MCP: map it in `apps/core/agent-surface/<group>.json` as [Agent surface](./agent-surface.md) describes.

Routes follow a modular pattern with separate files for each endpoint:

```typescript
// src/routes/v1/resource/get.ts
import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "@/helpers/error";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { ok } from "@/helpers/response";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";

import { resourceSchema } from "@/schemas/resource.schema.js";

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Resources"],
  responses: {
    200: jsonSuccessResponse(z.array(resourceSchema), "Retrieve all resources"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { user } = c.var;
    const data = await fetchData();

    if (!data) {
      throw notFound("Resource not found");
    }

    return ok(c, resourceSchema.parse(data));
  });
}
```

Then mount it in the resource's `index.ts`:

```typescript
// src/routes/v1/resource/index.ts
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountGetResource from "./get.js";

const app = new OpenAPIHonoWithAuth();

mountGetResource(app);

export default app;
```

## Creating OpenAPI Route Definition

Use the OpenAPI helper utilities for consistent response schemas:

```typescript
import { createRoute, z } from "@hono/zod-openapi";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";

const dataSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .openapi("Data");

const route = createRoute({
  method: "get",
  path: "/",
  tags: ["Data"],
  responses: {
    200: jsonSuccessResponse(z.array(dataSchema), "Retrieve all data"),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    // Handler implementation
  });
}
```

## Testing a Route

- **Mocked Prisma beside the route.** Cover a route with `post.test.ts` (or the method's name) next to it, mocking `@/lib/db/prisma` and only the helpers the test must control, so access checks and mappers still run for real. `src/routes/v1/chats/rooms/[id]/messages/[messageId]/pin/post.test.ts` is the pattern. Add new cases there, not to the database-backed `*.integration.test.ts` files: those skip silently when their database env is unset, so they look like coverage while nothing runs (`admin.integration.test.ts` is the exception, a mocked router test that always runs; see `apps/core/vitest.config.ts`). A `*.postgres.test.ts` is the exception when real PostgreSQL behaviour is the point, and required for money and permission queries ([PostgreSQL tests](./concurrency.md#postgresql-tests)); CI runs those.
- **Seams when the logic is raw SQL.** Mocked Prisma supplies the rows, so no test proves a `$queryRaw` query; review establishes it once. Test, highest first: the route contract (assert the response body), the pure decision function, then thin component tests. Skip broad `expect(sql).toContain(…)` assertions, which pass on a wrong query that keeps the literal and block refactors; one narrow assertion that a named ADR predicate is still present is fine as a tripwire.
- **Keep the Prisma double free of Hono.** A `vi.mock("@/lib/db/prisma", async () => (await import(…)).double)` factory hangs Vitest with no output when that fixture transitively imports `@/lib/hono`, `@/helpers/error-handler` or anything else that imports Prisma: the factory awaits a module that awaits the mock. Put the double in a file that imports `@/` modules only as types, and the app helper in another (`src/test-fixtures/task-schedule.ts` and `task-schedule-app.ts`).

## Endpoint Migration Pattern (`/{id}` to `/me`)

When the authentication context already identifies the caller (for example `authContext.coworkerId`), `/me` (or the target path) is the default:

- `GET /resource/me`
- `GET /resource/me/...`
- `POST /resource/me/...`

Do not keep two paths. A deprecated `/{id}` fallback stays only when a named installed client still calls it. Then mark that operation `deprecated: true` in `createRoute(...)` with a sunset date, keep its behavior and auth checks consistent with `/me`, and mount static `/me` before dynamic `/{id}`. Otherwise follow [Removing an Operation](#removing-an-operation).

Required tests for migration PRs:

- OpenAPI contract: `/me` (or the target path) exists.
- Auth helper tests for missing self identity (`403`) and valid self identity.
- If a named client still needs a fallback: that operation is `deprecated: true` and the sunset is named. Do not assert that fallbacks exist as the default required test.

## Removing an Operation

A client counts as migrated only when every installed Apple build has stopped calling the operation. Installed builds keep calling whatever their CoreAPI snapshot selected, so removing an operation (method and path) that any version of `apps/apple/Packages/CoreAPI/Sources/CoreAPI/openapi.json` ever selected is a one-way door: those builds get a 404. A build that sends `X-Sokosumi-Client` reads the 404's `route_not_found` kind and tells the person to update; an older build shows "Couldn't reach Core. Check your connection and try again."

A PR that removes such an operation:

1. Lists each removed operation the Apple app ever selected. From the repository root, `git log -S'<path>' -- apps/apple/Packages/CoreAPI/Sources/CoreAPI/openapi.json` shows when the snapshot added and dropped it.
2. States which installed builds break (every build published from `main` before the Apple commit that dropped the operation) and the message they show.
3. Names the first published build that no longer calls it. Before merge, `MACOS_MINIMUM_BUILD` on production Core is raised to that build, so older builds get 426 `client_update_required` and an update prompt instead. [ADR 0053](../adr/0053-core-turns-away-outdated-apple-builds.md) has the header and how to find a build number.
4. Gets the user's explicit go-ahead before merge.

`src/routes/v1/apple-client-operations.openapi.test.ts` fails while the in-tree snapshot still selects an operation Core no longer serves. Refreshing the snapshot clears the test, not the installed builds, so the four steps still apply.

Only Core's catch-all answers `route_not_found`. Never answer a missing resource with that kind: the app would tell the person to update.

Making a required response field nullable also reaches installed builds. The Apple client is generated from that snapshot by swift-openapi-generator, which turns a field in a schema's `required` list into a non-optional Swift property, so a `null` there is expected to fail decoding of the whole response (not tested). Grep `apps/apple` for the field and plan the Apple release before Core can send `null`.

## Cursor-Based Pagination

**Always use cursor-based pagination for list endpoints** that may return large datasets. This ensures consistent performance and a better user experience.

### Required Imports

```typescript
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { jsonPaginatedSuccessResponse } from "@/helpers/openapi";
import { cursorPaginationQuerySchema } from "@/schemas/pagination.schema";
import { ok } from "@/helpers/response";
```

### Route Definition

Use `cursorPaginationQuerySchema` for query parameters and `jsonPaginatedSuccessResponse` for the response:

```typescript
const route = createRoute({
  method: "get",
  path: "/{id}/messages",
  description: "Get items (paginated)",
  tags: ["Resources"],
  request: {
    params: paramsSchema,
    query: cursorPaginationQuerySchema, // Standard pagination query params
  },
  responses: {
    200: jsonPaginatedSuccessResponse(
      z.array(itemSchema),
      "Items retrieved successfully",
      {
        data: [/* example items */],
        meta: {
          timestamp: "2025-01-21T12:00:00.000Z",
          requestId: "550e8400-e29b-41d4-a716-446655440000",
          pagination: {
            cursor: null,
            limit: 20,
            total: 100,
            nextCursor: "item_id_123",
          },
        },
      },
    ),
    401: jsonErrorResponse("Unauthorized"),
    404: jsonErrorResponse("Not Found"),
  },
});
```

### Implementation Pattern

Follow this exact pattern for consistent pagination:

```typescript
export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { authContext } = c.var;
    const { id } = c.req.valid("param");
    const queryParams = c.req.valid("query");

    // Parse pagination parameters
    const { cursor, take, skip } = parseCursorPagination(queryParams);
    const takePlusOne = take + 1; // Fetch one extra to detect hasMore

    // Build where clause
    const where = {
      resourceId: id,
      // Add other filters as needed
    };

    // Fetch items and count in parallel
    const [items, count] = await prisma.$transaction([
      prisma.resourceItem.findMany({
        where,
        take: takePlusOne,
        skip,
        cursor: cursor ? { id: cursor } : undefined,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], // Always include id for stable pagination
      }),
      prisma.resourceItem.count({ where }),
    ]);

    // Determine if there are more items
    const hasMore = items.length === takePlusOne;
    const pagedItems = items.slice(0, take); // Remove the extra item

    // Create pagination metadata
    const paginationMeta = createPaginationMeta(
      pagedItems,
      count,
      take,
      hasMore,
      cursor,
    );

    // Return response with pagination metadata
    return ok(c, z.array(itemSchema).parse(pagedItems), paginationMeta);
  });
}
```

### Key Requirements

1. **Query Schema**: Always use `cursorPaginationQuerySchema` - it provides `cursor` (optional string) and `limit` (number, defaults to 20, max 100)

2. **Response Schema**: Use `jsonPaginatedSuccessResponse` instead of `jsonSuccessResponse` for paginated endpoints

3. **Take + 1 Pattern**: Always fetch `take + 1` items to detect if there are more pages without an extra count query

4. **Ordering**: Always include `id` as a secondary sort field for stable pagination:

   ```typescript
   orderBy: [{ createdAt: "asc" }, { id: "asc" }]
   ```

5. **Pagination Metadata**: Use `createPaginationMeta()` helper which automatically:
   - Sets `cursor` (current cursor or null)
   - Sets `limit` (items per page)
   - Sets `total` (total count)
   - Sets `nextCursor` (ID of last item if hasMore, otherwise null)

6. **Response Helper**: Pass pagination metadata as the third parameter to `ok()`:

   ```typescript
   return ok(c, data, paginationMeta);
   ```

### Example: Reference Implementation

See `apps/core/src/routes/v1/coworkers/me/events/get.ts` and `apps/core/src/routes/v1/chats/rooms/[id]/messages/get.ts` for complete reference implementations.

## Accessing Job-Related Resources

Jobs have associated files (blobs) and links that can be accessed through Prisma queries:

```typescript
import prisma from "@/lib/db/prisma";
import { flattenLinkJobId, linkWithJobIdInclude } from "@/types/link";

// Get files for a job
const blobs = await prisma.blob.findMany({
  where: { event: { jobId } },
  include: {
    event: {
      select: {
        jobId: true,
      },
    },
  },
});
const files = blobs.map((blob) => ({
  ...blob,
  jobId: blob.event.jobId,
  size: blob.size ? Number(blob.size) : null,
}));

// Get links for a job
const links = await prisma.link.findMany({
  where: { event: { jobId } },
  include: linkWithJobIdInclude,
});
const flattenedLinks = links.map(flattenLinkJobId);
```

## Authentication Classes

Use type-safe Hono class that automatically applies authentication:

```typescript
import { OpenAPIHonoWithAuth } from "@/lib/hono";

const app = new OpenAPIHonoWithAuth();
```

This class applies `authMiddleware` (`src/middleware/auth.ts`) itself. Do not add it again.

## Response Handling

Never call `c.json()` directly. Use the standardized response helpers: they keep every response in the same envelope.

### Success Responses

```typescript
import { ok, created, empty } from "@/helpers/response";

// Return data
return ok(c, { user });

// Return newly created resource
return created(c, { resource });

// No content to return
return empty(c);
```

### Error Responses

Never build error bodies with `c.json({ error: "..." }, statusCode)`. The global error handler writes the envelope:

```typescript
import {
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  conflict,
  unprocessableEntity,
} from "@/helpers/error";

// ❌ Wrong
return c.json({ error: "Forbidden" }, 403);

// ✅ Correct
throw forbidden("You can only access your own user data");
```

Error helpers return an `HTTPException`. `throw` the result. A bare call does nothing.

A request whose body, query, or params fail the route's Zod schema returns **422** via `unprocessableEntity` (`defaultValidationHook` in `src/lib/hono.ts`), not 400. Tests for invalid input expect 422.

### Response format

- All success responses use `data` + `meta` structure
- All error responses use `error` + `message` + `meta` structure
- Don't create custom response formats

### Deliberate HTTP exceptions

Keep these departures from RFC 9110:

- 426 `client_update_required` sends no `Upgrade` header. It means the Apple build is too old, and installed builds depend on it ([ADR 0053](../adr/0053-core-turns-away-outdated-apple-builds.md)).
- `created()` sets no `Location`. Clients read `data.id`.
- `GET /v1/chats/invitations/{id}` marks a stale invitation `EXPIRED` on read. The write is idempotent and only records elapsed time.

## Datetime Schemas

Use the reusable datetime schema for consistent date handling:

```typescript
import { dateTimeSchema } from "@/helpers/datetime";

const schema = z.object({
  createdAt: dateTimeSchema,
  updatedAt: dateTimeSchema,
});
```

This schema automatically converts Date objects to ISO strings and validates ISO datetime format.

## Sync Route Pattern (Vercel)

For internal async-ack sync routes (immediate `200` response + background execution), use this pattern:

- Always use `waitUntil(...)` from `@vercel/functions` for background work.
- Do not use untracked fire-and-forget (`void` async) for long-running sync jobs.
- Locking must be ownership-safe:
  - `acquireLock` returns an owner token.
  - heartbeat updates `lockedAt` while work is running.
  - `releaseLock` uses compare-and-set (`key` + owner token).
- Add route/service tests for:
  - missing or invalid auth returns `401`
  - active lock returns `409`
  - async-ack returns `200` and starts background work once
  - timeout path keeps lock safety guarantees
  - stale ownership does not unlock a lock owned by another runner

## Page reads

**Page reads load ahead of the click.** Web loads a list or detail page's content before the user clicks: on a hover, on a predicted approach, and from back links. For that, web wraps the page's Core reads in `"use cache: private"`. So when you design a `GET` that a Web page renders, make it a pure read: no writes or side effects, and a result that depends only on the caller's session and the request. Keep the reads for the page's first view few, so one cached Web loader covers them (the tasks page's loader is `loadTasksPageData` in `apps/web/src/app/(app)/tasks/utils/tasks-page-data.ts`). The Web half of this rule is "Navigation opens a loaded page, not its skeleton" in [Web navigation](../../apps/web/web-reference.md#navigation-opens-a-loaded-page-not-its-skeleton).

## Authentication gotchas

- Session cookies must be forwarded with requests (`credentials: "include"`) and rely on Core's Better Auth configuration ([Core origins and IDs](./auth.md#core-origins-and-ids))
- Coworker and Soko Bot tokens may only `GET` `/users/{id}`, its `/credits`, `/organizations`, `/organizations/{id}/credits`, `/workspaces`, and `/workspaces/preferred` (`src/routes/v1/users/user-coworker-route-allowlist.ts`); every other `/users` route answers them 403. Both workspace reads skip the context binding and narrow their result instead (`AGENT_SELF_FILTERING_USER_SUBPATH_PATTERNS`). Mounting a new user route for agents means extending that allowlist
- API-key and OAuth requests set `organizationId: null` (`src/middleware/auth.ts`), so `workspaceMiddleware` resolves their personal workspace. To widen an owner-only write to organization members, filter `ownerId` OR `workspaceId`; a `workspaceId` filter alone locks those callers out of their organization's rows. Web can gate the same action separately (`readOnly` in `load-job-details.ts`), so check the loader too

## Route write behaviour

Paths in this section are relative to the repository root.

- **Refuse a write nothing honors.** A setting the worker ignores for some values (Cuso parks and dismisses social channels only) is rejected for those values with the worker's own predicate (`isMarketingFilePiece`), and readers skip values already stored. An accepted one hides work that still gets made.
- **A router wrapper is not a pass-through.** Each `OpenAPIHonoWithAuth` instance runs auth again, and each pass spends a slot of a user API key's rate limit, so removing a router that only mounts others changes when the caller gets a 429. Routes and OpenAPI output staying equal does not show that.
