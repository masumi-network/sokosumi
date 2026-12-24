import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mountEmailPost from "./[id]/emails/post.js";
import mountMemberDelete from "./[id]/members/[userId]/delete.js";
import mountMemberPut from "./[id]/members/[userId]/put.js";
import mountMembersGet from "./[id]/members/get.js";
import mountPatch from "./[id]/patch.js";
import mountAttachmentGet from "./[id]/threads/[threadId]/emails/[emailId]/attachments/[attachmentId]/get.js";
import mountForwardPost from "./[id]/threads/[threadId]/emails/[emailId]/forward/post.js";
import mountEmailHtmlGet from "./[id]/threads/[threadId]/emails/[emailId]/html/get.js";
import mountReplyTargetGet from "./[id]/threads/[threadId]/emails/[emailId]/reply-target/get.js";
import mountThreadGet from "./[id]/threads/[threadId]/get.js";
import mountReadPost from "./[id]/threads/[threadId]/read/post.js";
import mountReplyPost from "./[id]/threads/[threadId]/reply/post.js";
import mountThreadsGet from "./[id]/threads/get.js";
import mountAvailability from "./availability/get.js";
import mountGet from "./get.js";

const app = new OpenAPIHonoWithAuth({ includeWorkspaceContext: true });

mountAvailability(app);
mountGet(app);
mountThreadsGet(app);
mountThreadGet(app);
mountEmailHtmlGet(app);
mountAttachmentGet(app);
mountReplyTargetGet(app);
mountReplyPost(app);
mountForwardPost(app);
mountEmailPost(app);
mountReadPost(app);
mountPatch(app);
mountMembersGet(app);
mountMemberPut(app);
mountMemberDelete(app);

export default app;
