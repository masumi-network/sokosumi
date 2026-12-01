import { createRoute, z } from "@hono/zod-openapi";
import { CHAT_ROOM_FILE_MAX_SIZE_BYTES } from "@sokosumi/utils";

import { getBetterAuthPublicBaseUrl } from "@/config/env";
import { jsonErrorResponse, jsonSuccessResponse } from "@/helpers/openapi";
import { created } from "@/helpers/response";
import { createChatRoomFileUploadLink } from "@/lib/blob";
import prisma from "@/lib/db/prisma";
import {
  type OpenAPIHonoWithAuth,
  withOrganizationSlugHeaderParameter,
} from "@/lib/hono";
import { requireUserAuthContext } from "@/middleware/auth";
import {
  chatRoomFileUploadUrlSchema,
  createChatRoomFileUploadSessionRequestSchema,
} from "@/schemas/chat-room-file-upload.schema";

import { requireWritableChatRoom } from "../../writable-chat-room";
import { requireChatRoomFileUpload } from "./upload-policy";

const paramsSchema = z.object({
  id: z
    .string()
    .uuid()
    .openapi({
      param: { name: "id", in: "path" },
      example: "550e8400-e29b-41d4-a716-446655440000",
    }),
});

const route = withOrganizationSlugHeaderParameter(
  createRoute({
    method: "post",
    path: "/{id}/files/upload-url",
    description: [
      "Mint a one-use link to attach one file to a message in this room, for a caller that can only send JSON (MCP).",
      "The link carries no session: it can upload this one file and nothing else.",
      "",
      "1. POST `filename`, `contentType` and `size` (bytes; an upper bound works).",
      "2. Either PUT the bytes to `data.uploadUrl` with `data.headers`, or give a person `data.pageUrl` to drop the file in their browser.",
      "3. Post `![alt](data.url)` in `POST …/messages` content.",
      "",
      "The link takes one upload, of at most `size` bytes and of `contentType`, until `expiresAt` (15 minutes).",
      `Max size: ${CHAT_ROOM_FILE_MAX_SIZE_BYTES} bytes. MIME allowlist matches user uploads.`,
    ].join("\n"),
    tags: ["Chat Rooms"],
    request: {
      params: paramsSchema,
      body: {
        required: true,
        content: {
          "application/json": {
            schema: createChatRoomFileUploadSessionRequestSchema,
          },
        },
      },
    },
    responses: {
      201: jsonSuccessResponse(
        chatRoomFileUploadUrlSchema,
        "One-use upload link created",
      ),
      400: jsonErrorResponse("Bad Request"),
      401: jsonErrorResponse("Unauthorized"),
      403: jsonErrorResponse("Forbidden"),
      404: jsonErrorResponse("Room not found"),
      413: jsonErrorResponse("Payload Too Large"),
      503: jsonErrorResponse("Service Unavailable"),
    },
  }),
);

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { id: roomId } = c.req.valid("param");
    const { token, file } = requireChatRoomFileUpload(c.req.valid("json"));
    const { userId } = requireUserAuthContext(c.var.authContext);
    await requireWritableChatRoom(roomId, userId, prisma);

    const link = await createChatRoomFileUploadLink(
      userId,
      roomId,
      file,
      token,
    );

    return created(
      c,
      chatRoomFileUploadUrlSchema.parse({
        uploadUrl: link.uploadUrl,
        method: "PUT",
        headers: { "x-content-type": file.contentType },
        // The fragment never reaches a server, so the PUT URL stays out of logs.
        // base64url, so no host can re-encode it on the way.
        pageUrl: `${getBetterAuthPublicBaseUrl().replace(/\/$/, "")}/v1/public/chat-upload#${Buffer.from(link.uploadUrl).toString("base64url")}`,
        url: link.url,
        expiresAt: link.expiresAt,
        maxSizeBytes: file.size,
      }),
    );
  });
}
