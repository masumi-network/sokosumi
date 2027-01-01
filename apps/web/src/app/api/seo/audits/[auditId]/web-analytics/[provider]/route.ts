import { readSeoWebAnalyticsResponse } from "@/lib/seo/web-analytics-response";

export const maxDuration = 300;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ auditId: string; provider: string }> },
) {
  const { auditId, provider } = await params;
  return readSeoWebAnalyticsResponse(
    request,
    { kind: "audit", id: auditId },
    provider,
  );
}
