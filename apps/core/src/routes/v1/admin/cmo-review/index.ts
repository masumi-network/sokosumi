import { createNestedOpenAPIHono } from "@/lib/hono";

import mountApproveAdminCmoReviewPost from "./[postId]/approve/post.js";
import mountCancelAdminCmoReviewPost from "./[postId]/cancel/post.js";
import mountFlagAdminCmoReviewPost from "./[postId]/flag/post.js";
import mountReplaceAdminCmoReviewMedia from "./[postId]/media/post.js";
import mountCreateAdminCmoReviewMediaUpload from "./[postId]/media/upload/post.js";
import mountRegenerateAdminCmoReviewPost from "./[postId]/regenerate/post.js";
import mountRewriteAdminCmoReviewPost from "./[postId]/rewrite/post.js";
import mountGetAdminCmoReviewBrand from "./projects/[projectId]/brand/get.js";
import mountCancelAdminCmoReviewOverdue from "./projects/[projectId]/cancel-overdue/post.js";
import mountListAdminCmoReviewQueue from "./queue/get.js";
import mountRespaceAdminCmoReviewPosts from "./respace/post.js";
import mountListAdminCmoReviewStuck from "./stuck/get.js";

const app = createNestedOpenAPIHono();

mountListAdminCmoReviewQueue(app);
mountListAdminCmoReviewStuck(app);
mountApproveAdminCmoReviewPost(app);
mountRewriteAdminCmoReviewPost(app);
mountRegenerateAdminCmoReviewPost(app);
mountFlagAdminCmoReviewPost(app);
mountCancelAdminCmoReviewPost(app);
mountCreateAdminCmoReviewMediaUpload(app);
mountReplaceAdminCmoReviewMedia(app);
mountGetAdminCmoReviewBrand(app);
mountCancelAdminCmoReviewOverdue(app);
mountRespaceAdminCmoReviewPosts(app);

export default app;
