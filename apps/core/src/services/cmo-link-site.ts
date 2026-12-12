import type { Prisma } from "@sokosumi/database";
import { brandBrainSchema } from "@sokosumi/soko-bot";

export async function cmoLinkSite(
  db: Prisma.TransactionClient,
  projectId: string,
) {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { websiteUrl: true, brandBrain: { select: { body: true } } },
  });
  const brain = brandBrainSchema.safeParse(project?.brandBrain?.body);
  return {
    siteUrl: project?.websiteUrl,
    offers: brain.data?.offers?.flatMap((offer) =>
      offer.url ? [offer.url] : [],
    ),
  };
}
