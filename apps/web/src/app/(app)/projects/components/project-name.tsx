import { ProjectAvatar } from "@/app/projects/components/project-avatar";

/** A project in a list column: its logo and its name on one line. */
export function ProjectName({
  project,
}: {
  project: { name: string; logo?: string | null };
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ProjectAvatar
        name={project.name}
        logo={project.logo}
        className="size-4 rounded-sm"
      />
      <span className="truncate">{project.name}</span>
    </span>
  );
}
