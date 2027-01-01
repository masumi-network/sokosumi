import { seoWebAnalyticsSitesResponse } from "@/lib/seo/web-analytics-response";

export const maxDuration = 300;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string; provider: string }> },
) {
  const { projectId, provider } = await params;
  return seoWebAnalyticsSitesResponse(
    request,
    { kind: "project", id: projectId },
    provider,
  );
}
