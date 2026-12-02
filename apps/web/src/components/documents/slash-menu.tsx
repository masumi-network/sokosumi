"use client";

export interface SlashItem {
  id: string;
  /** Message key under `App.Documents.slash`. */
  label: string;
  hint: string;
  insert: string;
  /** Characters back from the end of `insert` to put the caret. */
  back?: number;
  keywords: string;
}

export const SLASH_ITEMS: SlashItem[] = [
  {
    id: "h1",
    label: "h1",
    hint: "#",
    insert: "# ",
    keywords: "heading title h1",
  },
  { id: "h2", label: "h2", hint: "##", insert: "## ", keywords: "heading h2" },
  {
    id: "h3",
    label: "h3",
    hint: "###",
    insert: "### ",
    keywords: "heading h3",
  },
  {
    id: "bullet",
    label: "bullet",
    hint: "-",
    insert: "- ",
    keywords: "bulleted list ul",
  },
  {
    id: "number",
    label: "number",
    hint: "1.",
    insert: "1. ",
    keywords: "numbered list ol",
  },
  {
    id: "task",
    label: "task",
    hint: "[ ]",
    insert: "- [ ] ",
    keywords: "task todo checklist",
  },
  {
    id: "quote",
    label: "quote",
    hint: ">",
    insert: "> ",
    keywords: "quote blockquote",
  },
  {
    id: "code",
    label: "code",
    hint: "```",
    insert: "```\n\n```",
    back: 4,
    keywords: "code block",
  },
  {
    id: "table",
    label: "table",
    hint: "|",
    insert: "| Column | Column |\n| --- | --- |\n|  |  |\n",
    keywords: "table grid",
  },
  {
    id: "divider",
    label: "divider",
    hint: "---",
    insert: "---\n",
    keywords: "divider rule hr",
  },
  {
    id: "callout",
    label: "callout",
    hint: "💡",
    insert: "> 💡 ",
    keywords: "callout note",
  },
  {
    id: "image",
    label: "image",
    hint: "",
    insert: "",
    keywords: "image picture upload",
  },
  {
    id: "fileLink",
    label: "fileLink",
    hint: "[[",
    insert: "[[",
    keywords: "link file sokosumi",
  },
];

export function SlashMenu(props: {
  x: number;
  y: number;
  items: SlashItem[];
  index: number;
  labels: Record<string, string>;
  onPick(item: SlashItem): void;
}) {
  // Flip above the caret when there is no room below.
  const below =
    typeof window === "undefined" || window.innerHeight - props.y > 320;
  return (
    <div
      role="listbox"
      aria-label={props.labels.slashTitle}
      className="fixed z-50 max-h-72 w-60 overflow-auto rounded-lg border bg-popover p-1 text-sm shadow-lg"
      style={{
        left: props.x,
        ...(below
          ? { top: props.y + 6 }
          : { bottom: window.innerHeight - props.y + 28 }),
      }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {props.items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === props.index}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left aria-selected:bg-accent"
          onClick={() => props.onPick(item)}
        >
          <span>{props.labels[`slash_${item.label}`]}</span>
          <span className="ml-auto text-muted-foreground text-xs">
            {item.hint}
          </span>
        </button>
      ))}
    </div>
  );
}
