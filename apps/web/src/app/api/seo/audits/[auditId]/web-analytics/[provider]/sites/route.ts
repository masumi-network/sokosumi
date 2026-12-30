import { seoWebAnalyticsSitesResponse } from "@/lib/seo/web-analytics-response";

export const maxDuration = 300;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ auditId: string; provider: string }> },
) {
  const { auditId, provider } = await params;
  return seoWebAnalyticsSitesResponse(
    request,
    { kind: "audit", id: auditId },
    provider,
  );
}
