import {
  CircleAlert,
  FolderKanban,
  type LucideIcon,
  SearchX,
} from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

const ICONS = { first: FolderKanban, none: SearchX, error: CircleAlert };
const ROLES = { first: undefined, none: "status", error: "alert" } as const;

/**
 * The one way a page says there is nothing to list: nothing exists yet
 * (`first`), nothing matches (`none`) or it did not load (`error`). It stands
 * where the list would, in the same box.
 */
export function PageEmpty({
  kind,
  icon,
  title,
  description,
  action,
  className,
}: {
  kind: keyof typeof ICONS;
  icon?: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <EmptyState
      icon={icon ?? ICONS[kind]}
      title={title}
      description={description}
      messageRole={ROLES[kind]}
      className={cn(LIST_BOX_CLASS, "min-h-60 py-10", className)}
      action={
        action ? (
          <div className="flex flex-wrap justify-center gap-2">{action}</div>
        ) : undefined
      }
    />
  );
}
