import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { APP_MAIN_MOBILE_PT_CLASS } from "@/app/components/app-shell-safe-area";
import JobDetailsView from "@/components/jobs/job-details/job-details-view";
import { Badge } from "@/components/ui/badge";
import { siteConfig } from "@/config/site";
import { getAgentResolvedImage } from "@/lib/helpers/agent";
import { PREPROD } from "@/lib/network/network-choice";
import { shareService } from "@/lib/services/share.service";
import { SharedProjectView } from "../components/shared-project-view";
import { SharedTaskView } from "../components/shared-task-view";

export const instant = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  // Start translations and token resolution immediately so metadata does not
  // waterfall: translations ∥ (params → shared resource).
  const translationsPromise = Promise.all([
    getTranslations("Share.Jobs.Metadata"),
    getTranslations("Share.Tasks.Metadata"),
    getTranslations("Share.Projects.Metadata"),
  ]);
  await connection();
  const { token } = await params;
  const resourcePromise = shareService.getPubliclySharedResource(token);

  const [[tJobs, tTasks, tProjects], resource] = await Promise.all([
    translationsPromise,
    resourcePromise,
  ]);

  if (!resource) {
    return notFound();
  }

  const disallowIndexing = !resource.share.allowSearchIndexing;
  const robotsMetadata: Pick<Metadata, "robots"> | undefined = disallowIndexing
    ? {
        robots: {
          index: false,
          follow: false,
          googleBot: {
            index: false,
            follow: false,
          },
        },
      }
    : undefined;

  if (resource.kind === "job") {
    const agentImage = getAgentResolvedImage(resource.job.agent);
    const userName = resource.job.owner?.name;
    const jobName = resource.job.name ?? tJobs("defaultName");

    return {
      title: tJobs("title", { name: jobName }),
      description: tJobs("description"),
      openGraph: {
        title: tJobs("title", { name: jobName }),
        description: tJobs("description"),
        type: "article",
        url: `${siteConfig.url}/share/${token}`,
        authors: userName ? [userName] : undefined,
        images: agentImage
          ? [
              {
                url: agentImage,
                width: 400,
                height: 250,
                alt: jobName,
              },
            ]
          : [],
      },
      ...robotsMetadata,
    };
  }

  if (resource.kind === "project") {
    // Generic on purpose: link previews in chat apps never show the Project's name.
    return { title: tProjects("title"), ...robotsMetadata };
  }

  return {
    title: tTasks("title", { name: resource.task.name }),
    description: tTasks("description"),
    openGraph: {
      title: tTasks("title", { name: resource.task.name }),
      description: tTasks("description"),
      type: "article",
      url: `${siteConfig.url}/share/${token}`,
      images: resource.task.assignee?.image
        ? [
            {
              url: resource.task.assignee.image,
              width: 400,
              height: 250,
              alt: resource.task.assignee.name,
            },
          ]
        : [],
    },
    ...robotsMetadata,
  };
}

export default async function SharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  await connection();
  const { token } = await params;
  // Deduped with generateMetadata via React cache() in shareService.
  const resource = await shareService.getPubliclySharedResource(token);
  if (!resource) {
    return notFound();
  }

  if (resource.kind === "job") {
    const preprodLabel =
      resource.job.network === PREPROD
        ? (await getTranslations("App.Network"))("publicShareLabel")
        : null;
    const containerClass = preprodLabel
      ? "container mx-auto flex flex-col gap-3 p-4 md:p-0 md:px-8"
      : "container mx-auto flex justify-center p-4 md:p-0 md:px-8";
    return (
      <div className={containerClass}>
        {preprodLabel ? (
          <div className={`${APP_MAIN_MOBILE_PT_CLASS} md:pt-4`}>
            <Badge variant="muted" data-testid="public-share-preprod-label">
              {preprodLabel}
            </Badge>
          </div>
        ) : null}
        <JobDetailsView
          job={resource.job}
          className="w-full"
          readOnly
          publicJobLayout
        />
      </div>
    );
  }

  if (resource.kind === "project") {
    // Left edge lines up with the header logo (24px); rows stay a readable width.
    return (
      <div className="w-full max-w-3xl px-6 pb-8">
        {await SharedProjectView({ project: resource.project })}
      </div>
    );
  }

  const { task } = resource;

  return (
    <div className="container mx-auto flex justify-center p-4 md:p-0 md:px-8">
      {await SharedTaskView({ task })}
    </div>
  );
}
