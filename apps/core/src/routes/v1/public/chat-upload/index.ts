import { OpenAPIHono } from "@hono/zod-openapi";

import { defaultValidationHook } from "@/lib/hono";

import mountGet from "./get.js";

const app = new OpenAPIHono({ defaultHook: defaultValidationHook });
mountGet(app);

export default app;
