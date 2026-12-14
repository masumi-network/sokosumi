import { createNestedOpenAPIHono } from "@/lib/hono";

import mountApproveAdminCmoReviewPost from "./[postId]/approve/post.js";
import mountRegenerateAdminCmoReviewPost from "./[postId]/regenerate/post.js";
import mountRewriteAdminCmoReviewPost from "./[postId]/rewrite/post.js";
import mountListAdminCmoReviewQueue from "./queue/get.js";

const app = createNestedOpenAPIHono();

mountListAdminCmoReviewQueue(app);
mountApproveAdminCmoReviewPost(app);
mountRewriteAdminCmoReviewPost(app);
mountRegenerateAdminCmoReviewPost(app);

export default app;
