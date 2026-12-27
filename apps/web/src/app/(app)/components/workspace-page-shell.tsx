import { PROJECTS_WORKSPACE_SHELL_CLASS } from "@/app/projects/constants";
import { cn } from "@/lib/utils";

/**
 * The width and stacking every top-level destination shares. A page whose
 * content holds its own `h1`, as every `PageHeader` does, passes no title: two
 * would compete. A title given here is an `sr-only` `h1`.
 */
export function WorkspacePageShell({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <div className={cn(PROJECTS_WORKSPACE_SHELL_CLASS, "min-w-0", className)}>
      {title ? <h1 className="sr-only">{title}</h1> : null}
      {children}
    </div>
  );
}
