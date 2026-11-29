"use client";

import { Check, ChevronsUpDown, FolderKanban } from "lucide-react";
import { type Ref, useMemo, useState } from "react";

import { ProjectAvatar } from "@/app/projects/components/project-avatar";
import type { ProjectFilterOption } from "@/app/tasks/utils/tasks-filters";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface TaskProjectSelectLabels {
  projectLabel: string;
  noneLabel: string;
  searchPlaceholder: string;
  emptyResults: string;
  placeholder?: string;
  projectCreate?: string;
  projectCreateNamed?: string;
}

interface TaskProjectSelectProps extends TaskProjectSelectLabels {
  projectOptions: ProjectFilterOption[];
  /** `undefined` means nothing was selected yet, `null` means no project. */
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  onCreateProject?: (searchQuery: string) => void;
  allowNone?: boolean;
  variant?: "field" | "chip" | "crumb";
  ref?: Ref<HTMLButtonElement>;
  invalid?: boolean;
  describedBy?: string;
}

const NO_PROJECT_VALUE = "__no_project__";

export function TaskProjectSelect({
  projectOptions,
  value,
  onChange,
  projectLabel,
  noneLabel,
  searchPlaceholder,
  emptyResults,
  placeholder,
  projectCreate,
  projectCreateNamed,
  onCreateProject,
  allowNone = true,
  variant = "field",
  ref,
  invalid,
  describedBy,
}: TaskProjectSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const selectedProject = useMemo(
    () => projectOptions.find((project) => project.id === value) ?? null,
    [projectOptions, value],
  );
  const optionItems = useMemo(() => {
    if (!value || selectedProject) {
      return projectOptions;
    }

    return [{ id: value, name: value }, ...projectOptions];
  }, [projectOptions, selectedProject, value]);
  const selectedLabel =
    selectedProject?.name ??
    value ??
    (value === null
      ? noneLabel
      : variant !== "field"
        ? projectLabel
        : (placeholder ?? noneLabel));

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch("");
    }
  }

  function handleSelect(projectId: string | null) {
    onChange(projectId);
    handleOpenChange(false);
  }

  function handleCreateProject() {
    if (!onCreateProject) return;
    const trimmedQuery = search.trim();
    onCreateProject(trimmedQuery);
    handleOpenChange(false);
  }

  const createLabel = search.trim()
    ? projectCreateNamed?.replace("{name}", search.trim())
    : projectCreate;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant={variant === "crumb" ? "ghost" : "outline"}
          size={variant === "field" ? "default" : "sm"}
          role="combobox"
          aria-expanded={open}
          aria-label={projectLabel}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={cn(
            variant === "chip"
              ? "h-7 w-auto max-w-56 justify-start gap-1.5 rounded-full px-2.5 text-xs font-medium"
              : variant === "crumb"
                ? "text-foreground h-7 w-auto max-w-56 justify-start gap-1.5 rounded-md px-2 text-sm font-medium"
                : "w-full justify-between gap-2",
          )}
        >
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.5",
              variant === "field" && "flex-1 gap-2",
            )}
          >
            {selectedProject ? (
              <ProjectAvatar
                name={selectedProject.name}
                logo={selectedProject.logo}
                className={cn(
                  "shrink-0",
                  variant === "field" ? "size-5" : "size-4",
                )}
              />
            ) : variant !== "field" ? (
              <FolderKanban className="size-3.5 shrink-0" aria-hidden />
            ) : null}
            <span
              className={cn(
                "truncate",
                value ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {selectedLabel}
            </span>
          </span>
          <ChevronsUpDown
            className={cn(
              "shrink-0 opacity-50",
              variant === "field" ? "size-4" : "size-3.5",
            )}
            aria-hidden
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn(
          "p-0",
          variant === "field" ? "w-(--radix-popover-trigger-width)" : "w-72",
        )}
        aria-label={projectLabel}
      >
        <Command
          className="**:data-[slot=command-list]:max-h-72"
          shouldFilter
          label={searchPlaceholder}
        >
          <CommandInput
            autoFocus
            placeholder={searchPlaceholder}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>{emptyResults}</CommandEmpty>
            {allowNone && (
              <CommandItem
                value={NO_PROJECT_VALUE}
                keywords={[noneLabel]}
                onSelect={() => handleSelect(null)}
              >
                <span className="flex-1 truncate">{noneLabel}</span>
                <Check
                  className={cn(
                    "size-4",
                    value === null ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden
                />
              </CommandItem>
            )}
            {optionItems.map((project) => (
              <CommandItem
                key={project.id}
                value={project.id}
                keywords={[project.name]}
                onSelect={() => handleSelect(project.id)}
              >
                <ProjectAvatar
                  name={project.name}
                  logo={project.logo}
                  className="size-5 shrink-0"
                />
                <span className="flex-1 truncate">{project.name}</span>
                <Check
                  className={cn(
                    "size-4",
                    project.id === value ? "opacity-100" : "opacity-0",
                  )}
                  aria-hidden
                />
              </CommandItem>
            ))}
            {onCreateProject && createLabel ? (
              <CommandItem
                forceMount
                value="__create_project__"
                keywords={[createLabel]}
                onSelect={handleCreateProject}
              >
                <span className="flex-1 truncate">{createLabel}</span>
              </CommandItem>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
