import {
  jobInclude,
  Prisma,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { mapJobWithStatus } from "@sokosumi/database/helpers";
import {
  jobWithEvents,
  jobWithPurchase,
  jobWithShare,
  jobWithTransaction,
} from "@sokosumi/database/types/job";
import { convertCentsToCredits, removeSeoTaskRequest } from "@sokosumi/utils";

import { getAgentName } from "@/helpers/agent";
import { loadJobSharedRelations } from "@/helpers/job";
import {
  type TaskCharge,
  withTaskEventTransactions,
} from "@/helpers/task-event-transactions";
import { taskEventCountsOn } from "@/lib/credits/policy";
import {
  createNetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { serializeJobDetails } from "@/types/job";

import { taskHoldsSearchConsoleData } from "./public-share-seo";

/** The most Tasks a Project's client page lists; its counts cover them all. */
const PUBLIC_PROJECT_TASK_LIMIT = 500;

interface PublicSharedTaskMilestone {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  channel: string;
  origin: string;
  status: string | null;
  comment: string | null;
  credits: number | null;
  transactionId: string | null;
  agentName: string | null;
  actorName: string | null;
  actorImage: string | null;
}

const publicTaskInclude = {
  assignee: {
    select: {
      id: true,
      name: true,
      slug: true,
      image: true,
    },
  },
  assigneeUser: {
    select: {
      id: true,
      name: true,
      image: true,
    },
  },
  jobs: {
    include: {
      ...jobWithEvents,
      ...jobWithPurchase,
      ...jobWithTransaction,
      ...jobWithShare,
      agent: {
        include: {
          metadataOverride: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  },
  files: {
    select: {
      id: true,
      name: true,
      fileUrl: true,
      mimeType: true,
      size: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  },
  events: {
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
      channel: true,
      agentName: true,
      status: true,
      comment: true,
      cents: true,
      network: true,
      user: {
        select: {
          name: true,
          image: true,
        },
      },
      coworker: {
        select: {
          name: true,
          image: true,
        },
      },
      sokoBot: {
        select: {
          name: true,
        },
      },
      charge: {
        select: {
          transactionId: true,
          transaction: { select: { amount: true } },
        },
      },
    },
    orderBy: {
      createdAt: "asc",
    },
  },
} as const satisfies Prisma.TaskInclude;

type PublicTaskRow = Prisma.TaskGetPayload<{
  include: typeof publicTaskInclude;
}>;

type PublicTaskWithRelations = Omit<PublicTaskRow, "events"> & {
  events: (Omit<PublicTaskRow["events"][number], "charge"> & {
    charge: TaskCharge | null;
  })[];
};

const {
  jobs: publicTaskJobsInclude,
  events: publicTaskEventsInclude,
  ...publicTaskSharedInclude
} = publicTaskInclude;
const { share: _share, ...publicTaskJobNetworkInclude } =
  publicTaskJobsInclude.include;
const { charge: _charge, ...publicTaskEventSharedSelect } =
  publicTaskEventsInclude.select;

async function isSharedJobHiddenByParentTask(
  taskId: string | null,
): Promise<boolean> {
  if (!taskId) return false;
  const parentTask = await prisma.task.findFirst({
    where: { id: taskId },
    select: {
      id: true,
      description: true,
      visibility: true,
      archivedAt: true,
    },
  });
  return (
    !parentTask ||
    parentTask.archivedAt !== null ||
    parentTask.visibility === TaskVisibility.PRIVATE ||
    (await taskHoldsSearchConsoleData(parentTask))
  );
}

async function getSplitPublicSharedJob<
  Share extends Prisma.PublicShareGetPayload<object> & { jobId: string },
>(shareRow: Share) {
  const mainnet = createNetworkScope("mainnet");
  const job = await mainnet.networkDb.job.findUnique({
    where: { id: shareRow.jobId },
    include: {
      events: jobInclude.events,
      transaction: jobInclude.transaction,
      purchase: jobInclude.purchase,
      agent: jobInclude.agent,
      refundedTransaction: jobInclude.refundedTransaction,
    } satisfies Prisma.JobInclude,
  });
  if (!job) {
    throw new Error(`Public share ${shareRow.id} is missing a target resource`);
  }
  if (await isSharedJobHiddenByParentTask(job.taskId)) {
    return null;
  }
  const [withShared] = await loadJobSharedRelations(mainnet.sharedDb, [job]);
  return {
    ...shareRow,
    job: { ...withShared, share: shareRow },
    task: null,
  };
}

async function getSplitPublicSharedResource(token: string) {
  const share = await prisma.publicShare.findUnique({
    where: { token },
    include: {
      task: {
        include: {
          ...publicTaskSharedInclude,
          events: {
            ...publicTaskEventsInclude,
            select: publicTaskEventSharedSelect,
          },
        },
      },
    },
  });
  if (!share) return null;
  const { task, ...shareRow } = share;
  // shortcut: a Job token on the split layout reads Mainnet from shared.jobShare; Preprod Job shares wait for ticket 33.
  if (shareRow.jobId !== null) {
    return getSplitPublicSharedJob({ ...shareRow, jobId: shareRow.jobId });
  }
  if (shareRow.projectId !== null) {
    return getPublicSharedProject({
      ...shareRow,
      projectId: shareRow.projectId,
    });
  }
  if (!task) {
    throw new Error(`Public share ${share.id} is missing a target resource`);
  }
  if (task.archivedAt || task.visibility === TaskVisibility.PRIVATE) {
    return null;
  }
  const jobs = await createNetworkScope("mainnet").networkDb.job.findMany({
    where: { taskId: task.id },
    include: publicTaskJobNetworkInclude,
    orderBy: publicTaskJobsInclude.orderBy,
  });
  const jobShares = jobs.length
    ? await prisma.publicShare.findMany({
        where: { jobId: { in: jobs.map((job) => job.id) } },
      })
    : [];
  const shareByJob = new Map(jobShares.map((row) => [row.jobId, row]));
  const withRelations: PublicTaskWithRelations = {
    ...task,
    jobs: jobs.map((job) => ({
      ...job,
      share: shareByJob.get(job.id) ?? null,
    })),
    events: await withTaskEventTransactions(prisma, task.events),
  };
  return {
    kind: "task" as const,
    share: { ...shareRow, job: null, task: withRelations },
    task: mapPublicTask(
      withRelations,
      await taskHoldsSearchConsoleData(withRelations),
    ),
  };
}

function mapPublicTaskMilestone(
  event: PublicTaskWithRelations["events"][number],
): PublicSharedTaskMilestone | null {
  // The public page leaves out the creation event.
  if (event.status === TaskStatus.CREATED) {
    return null;
  }

  const comment = event.comment?.trim() || null;
  // Prefer event.cents (auth mapTaskEvent). Fall back to spend amount for
  // historical settled rows that stored a transaction but null cents.
  const creditsFromCents =
    event.cents != null ? convertCentsToCredits(event.cents) : null;
  // A Preprod event's relation reads Mainnet's transaction of an equal id.
  const creditsFromSpend =
    taskEventCountsOn(event.network, "mainnet") &&
    event.charge?.transaction?.amount != null &&
    event.charge.transaction.amount < 0n
      ? convertCentsToCredits(event.charge.transaction.amount * -1n)
      : null;
  const credits = creditsFromCents ?? creditsFromSpend;

  if (!event.status && !comment && credits == null) {
    return null;
  }

  return {
    id: event.id,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    channel: event.channel,
    agentName: event.agentName,
    origin: event.channel,
    status: event.status,
    comment,
    credits,
    transactionId: event.charge?.transactionId ?? null,
    // Prefer order matches Core task events: sokoBot → coworker → user.
    actorName:
      event.sokoBot?.name ?? event.coworker?.name ?? event.user?.name ?? null,
    actorImage: event.coworker?.image ?? event.user?.image ?? null,
  };
}

function mapPublicTaskJob(
  taskJob: PublicTaskWithRelations["jobs"][number],
  holdsSearchConsoleData: boolean,
) {
  const job = mapJobWithStatus(taskJob);

  return {
    id: taskJob.id,
    createdAt: taskJob.createdAt,
    completedAt: job.completedAt,
    name: taskJob.name,
    status: job.status,
    agentName: getAgentName(taskJob.agent),
    // A Job link opens the Job's result, which can carry the same report.
    shareToken: holdsSearchConsoleData ? null : (taskJob.share?.token ?? null),
  };
}

function mapPublicTask(
  task: PublicTaskWithRelations,
  holdsSearchConsoleData: boolean,
) {
  const coworkerAssignee = task.assignee
    ? {
        id: task.assignee.id,
        name: task.assignee.name,
        slug: task.assignee.slug,
        image: task.assignee.image,
      }
    : null;
  const userAssignee = task.assigneeUser
    ? {
        id: task.assigneeUser.id,
        name: task.assigneeUser.name,
        slug: null,
        image: task.assigneeUser.image,
      }
    : null;
  const assignee = coworkerAssignee ?? userAssignee;

  return {
    id: task.id,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    name: task.name,
    // An SEO Task's request line holds its price terms: the public response carries only the readable text.
    description: task.description
      ? removeSeoTaskRequest(task.description) || null
      : null,
    status: task.status,
    assignee,
    /** @deprecated Use `assignee`. Coworker assignee only. */
    coworker: coworkerAssignee,
    jobs: task.jobs.map((job) => mapPublicTaskJob(job, holdsSearchConsoleData)),
    events: task.events
      .map((event) => mapPublicTaskMilestone(event))
      .filter((event): event is PublicSharedTaskMilestone => event !== null),
    files: (holdsSearchConsoleData ? [] : (task.files ?? []))
      .filter(
        (file): file is typeof file & { fileUrl: string } =>
          file.fileUrl !== null,
      )
      .map((file) => ({
        id: file.id,
        name: file.name,
        fileUrl: file.fileUrl,
        mimeType: file.mimeType ?? null,
        size: file.size != null ? Number(file.size) : null,
        createdAt: file.createdAt,
      })),
  };
}

export async function getPublicSharedResourceByToken(token: string) {
  let share:
    | Awaited<ReturnType<typeof getSplitPublicSharedJob>>
    | Prisma.PublicShareGetPayload<{
        include: {
          job: { include: typeof jobInclude };
          task: { include: typeof publicTaskInclude };
        };
      }>
    | null;
  const sharedLayout = networkUsesSharedSchema();
  if (!sharedLayout) {
    const split = await getSplitPublicSharedResource(token);
    if (!split) return null;
    if ("kind" in split) return split;
    share = split;
  } else {
    share = await prisma.publicShare.findUnique({
      where: { token },
      include: {
        job: {
          include: jobInclude,
        },
        task: {
          include: publicTaskInclude,
        },
      },
    });
  }

  if (!share) {
    return null;
  }

  if (share.job) {
    if (
      sharedLayout &&
      (await isSharedJobHiddenByParentTask(share.job.taskId))
    ) {
      return null;
    }

    return {
      kind: "job" as const,
      share,
      job: serializeJobDetails(mapJobWithStatus(share.job), "mainnet"),
    };
  }

  if (share.task) {
    if (share.task.archivedAt) {
      return null;
    }

    if (share.task.visibility === TaskVisibility.PRIVATE) {
      return null;
    }

    return {
      kind: "task" as const,
      share,
      task: mapPublicTask(
        share.task,
        await taskHoldsSearchConsoleData(share.task),
      ),
    };
  }

  if (share.projectId !== null) {
    return getPublicSharedProject({ ...share, projectId: share.projectId });
  }

  throw new Error(`Public share ${share.id} is missing a target resource`);
}

/**
 * A Project's client progress link: the Project name and, for each public,
 * unarchived Task in it, only the name, status, due day and last change.
 * Private Tasks never leave Core, nor do briefs, results, files or people.
 */
async function getPublicSharedProject<Share extends { projectId: string }>(
  share: Share,
) {
  const visible = { visibility: TaskVisibility.PUBLIC, archivedAt: null };
  const scope = { projectId: share.projectId, ...visible };
  // One snapshot: the list and both counts never disagree during a Task write.
  const [project, taskCount, doneTaskCount] = await prisma.$transaction(
    [
      prisma.project.findUnique({
        where: { id: share.projectId },
        select: {
          name: true,
          tasks: {
            where: visible,
            select: {
              id: true,
              name: true,
              status: true,
              dueOn: true,
              updatedAt: true,
            },
            orderBy: [
              { dueOn: { sort: "asc", nulls: "last" } },
              { createdAt: "asc" },
            ],
            // ponytail: lists the first 500; the counts cover every Task, and
            // the page says when the list stops. Page it if Projects outgrow it.
            take: PUBLIC_PROJECT_TASK_LIMIT,
          },
        },
      }),
      prisma.task.count({ where: scope }),
      prisma.task.count({
        where: {
          ...scope,
          status: { in: [TaskStatus.COMPLETED, TaskStatus.CANCELED] },
        },
      }),
    ],
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  if (!project) return null;

  return {
    kind: "project" as const,
    share,
    project: {
      name: project.name,
      taskCount,
      doneTaskCount,
      tasks: project.tasks.map((task) => ({
        ...task,
        dueOn: task.dueOn ? task.dueOn.toISOString().slice(0, 10) : null,
      })),
    },
  };
}
