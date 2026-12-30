import { savedSeoWebAnalyticsResponse } from "@/lib/seo/web-analytics-response";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
) {
  return savedSeoWebAnalyticsResponse(request, {
    kind: "project",
    id: (await params).projectId,
  });
}
