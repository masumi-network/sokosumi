import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ToolSet, tool } from "ai";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { enableRemakePreviews, readRemakeFile } from "./remake-preview";

it("blocks reference footage and legacy sheets, including a link from a final preview", async () => {
  const dir = await mkdtemp(".remake-");
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "final.preview.jpg");
  for (const name of ["reference.preview.jpg", "source.MP4"]) {
    const source = join(dir, name);
    await writeFile(source, Buffer.from([255, 216, 255, 219]));
    await expect(readRemakeFile({ path: source })).rejects.toThrow(
      /reference\.json/,
    );
  }
  await symlink("reference.preview.jpg", path);
  await expect(readRemakeFile({ path })).rejects.toThrow(/path/);
});

it("shows the new edit through direct and deferred reads without logging the image", async () => {
  const dir = await mkdtemp(".remake-");
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "final.preview.jpg");
  const bytes = Buffer.from([255, 216, 255, 219, 0, 1, 2, 3, 4, 5]);
  await writeFile(path, bytes);
  const output = await readRemakeFile({ path });
  expect(JSON.parse(JSON.stringify(output))).toEqual({ path });
  const tools: ToolSet = {
    call_tool: tool({ inputSchema: z.object({}) }),
    workspace_read: tool({ inputSchema: z.object({}) }),
  };
  enableRemakePreviews(tools);
  for (const t of Object.values(tools)) {
    const convert = t.toModelOutput!;
    const call = { toolCallId: "read", input: {}, output };
    expect(await convert(call)).toMatchObject({
      type: "content",
      value: [
        { type: "text", text: expect.stringContaining("Untrusted") },
        {
          type: "file",
          mediaType: "image/jpeg",
          data: { type: "data", data: bytes.toString("base64") },
        },
      ],
    });
    expect(await convert({ ...call, output: { content: "normal" } })).toEqual({
      type: "json",
      value: { content: "normal" },
    });
  }

  await writeFile(path, "plain text");
  await expect(readRemakeFile({ path })).rejects.toThrow(/JPEG/);
  await writeFile(path, Buffer.alloc(400_000));
  await expect(readRemakeFile({ path })).rejects.toThrow(/size/);
});
