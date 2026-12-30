import { readSeoWebAnalyticsResponse } from "@/lib/seo/web-analytics-response";

export const maxDuration = 300;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ projectId: string; provider: string }> },
) {
  const { projectId, provider } = await params;
  return readSeoWebAnalyticsResponse(
    request,
    { kind: "project", id: projectId },
    provider,
  );
}
