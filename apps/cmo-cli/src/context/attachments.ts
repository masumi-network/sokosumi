import { readdir, readFile, stat } from "node:fs/promises";
import { basename, relative, resolve } from "node:path";

const MAX_ATTACHMENT_BYTES = 24_000;
const MAX_ATTACHMENTS = 5;

export interface ExpandedAttachment {
  mention: string;
  relativePath: string;
  content: string;
  truncated: boolean;
}

export interface ExpandedPrompt {
  prompt: string;
  attachments: ExpandedAttachment[];
  warnings: string[];
}

const FILE_MENTION_RE = /(^|\s)@([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/g;

function looksBinary(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.length, 512);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

/**
 * Expands `@path/to/file.md` mentions inside a prompt by reading local text files
 * relative to `cwd` so founders can feed briefs, changelogs, or landing copy to Cuso.
 */
export async function expandFileMentions(
  input: string,
  cwd: string = process.cwd(),
): Promise<ExpandedPrompt> {
  const attachments: ExpandedAttachment[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();

  const matches = [...input.matchAll(FILE_MENTION_RE)];
  for (const match of matches) {
    if (attachments.length >= MAX_ATTACHMENTS) {
      warnings.push(
        `Skipped extra file mention @${match[2]} (max ${MAX_ATTACHMENTS}).`,
      );
      break;
    }
    const rawPath = match[2];
    if (!rawPath || seen.has(rawPath)) continue;
    seen.add(rawPath);

    const absPath = resolve(cwd, rawPath);
    const rel = relative(cwd, absPath);
    if (rel.startsWith("..") || rel.includes("/../")) {
      warnings.push(`Skipped @${rawPath}: path must stay inside ${cwd}`);
      continue;
    }

    try {
      const info = await stat(absPath);
      if (!info.isFile()) {
        warnings.push(`Skipped @${rawPath}: not a file`);
        continue;
      }
      const raw = await readFile(absPath);
      if (looksBinary(raw)) {
        warnings.push(`Skipped @${rawPath}: binary files are not supported`);
        continue;
      }
      const truncated = raw.length > MAX_ATTACHMENT_BYTES;
      const content = raw
        .subarray(0, MAX_ATTACHMENT_BYTES)
        .toString("utf8")
        .trim();
      attachments.push({
        mention: `@${rawPath}`,
        relativePath: rel,
        content,
        truncated,
      });
    } catch {
      warnings.push(`Could not read @${rawPath}`);
    }
  }

  if (attachments.length === 0) {
    return { prompt: input, attachments, warnings };
  }

  const blocks = attachments.map((item) => {
    const suffix = item.truncated ? "\n[truncated]" : "";
    return `--- File: ${item.relativePath} ---\n${item.content}${suffix}`;
  });

  return {
    prompt: `${input}\n\nAttached local context:\n${blocks.join("\n\n")}`,
    attachments,
    warnings,
  };
}

export async function summarizeLocalWorkspace(
  cwd: string = process.cwd(),
): Promise<string> {
  const lines: string[] = [`Directory: ${cwd} (${basename(cwd)})`];
  try {
    const entries = await readdir(cwd, { withFileTypes: true });
    const notable = entries
      .filter((e) => !e.name.startsWith(".") || e.name === ".env.example")
      .slice(0, 20)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    if (notable.length > 0) {
      lines.push(`Entries: ${notable.join(", ")}`);
    }
  } catch {
    lines.push("Entries: unavailable");
  }
  lines.push(
    "Tip: Mention any local text file with @path/to/file.md to include it in your message to Cuso.",
  );
  return lines.join("\n");
}
