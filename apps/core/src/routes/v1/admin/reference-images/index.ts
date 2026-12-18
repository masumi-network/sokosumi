import { createNestedOpenAPIHono } from "@/lib/hono";

import mountClaimAdminReferenceImages from "./claim/post.js";
import mountListAdminReferenceImages from "./get.js";
import mountReviewAdminReferenceImages from "./review/put.js";
import mountGetAdminReferenceImageSummary from "./summary/get.js";

const app = createNestedOpenAPIHono();

mountListAdminReferenceImages(app);
mountClaimAdminReferenceImages(app);
mountReviewAdminReferenceImages(app);
mountGetAdminReferenceImageSummary(app);

export default app;
