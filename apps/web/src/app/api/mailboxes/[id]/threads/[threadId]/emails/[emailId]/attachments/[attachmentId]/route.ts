import type { NextRequest } from "next/server";
import { proxyCoreFileContent } from "@/lib/clients/utils/proxy-core-file-content";

export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      threadId: string;
      emailId: string;
      attachmentId: string;
    }>;
  },
) {
  const { id, threadId, emailId, attachmentId } = await params;
  const response = await proxyCoreFileContent(
    request,
    `/mailboxes/${encodeURIComponent(id)}/threads/${encodeURIComponent(threadId)}/emails/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`,
  );
  // The shared proxy lets a browser keep a copy; mail must not outlive access.
  response.headers.set("cache-control", "private, no-store");
  return response;
}
