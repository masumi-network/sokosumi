import { describe, expect, it, vi } from "vitest";

import { createResponsesSseToV4Stream } from "./responses-sse-to-v4-stream.js";

function encodeSse(lines: string[]): ReadableStream<Uint8Array> {
  const text = lines.join("\n") + "\n\n";
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

async function collectStreamTextAndReasoning(
  stream: ReturnType<typeof createResponsesSseToV4Stream>,
): Promise<{ text: string; reasoning: Record<string, string> }> {
  const reader = stream.getReader();
  let text = "";
  const reasoning: Record<string, string> = {};

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || typeof value !== "object" || !("type" in value)) continue;

    if (value.type === "text-delta") {
      text += value.delta;
    }
    if (value.type === "reasoning-delta") {
      reasoning[value.id] = `${reasoning[value.id] ?? ""}${value.delta}`;
    }
  }

  return { text, reasoning };
}

describe("createResponsesSseToV4Stream", () => {
  it("does not emit synthetic prelude reasoning (avoids UIMessage start/end mismatch)", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_1"}}',
      'data: {"type":"response.output_text.delta","delta":"Hi"}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_1"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    const reasoningIds = new Set<string>();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "reasoning-start" &&
        typeof (value as { id?: string }).id === "string"
      ) {
        reasoningIds.add((value as { id: string }).id);
      }
    }

    expect(reasoningIds.has("sokosumi-prelude")).toBe(false);
  });

  it("recognizes response.created from JSON when event: line is omitted (response-metadata)", async () => {
    const body = encodeSse([
      'data: {"type":"response.created","response":{"id":"resp_2"}}',
      'data: {"type":"response.output_text.delta","delta":"x"}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let sawMetadata = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "response-metadata" &&
        (value as { id?: string }).id === "resp_2"
      ) {
        sawMetadata = true;
        break;
      }
    }
    expect(sawMetadata).toBe(true);
  });

  it("handles reasoning after text has started (interleaved SSE)", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_3"}}',
      'data: {"type":"response.output_text.delta","delta":"Hi"}',
      'data: {"type":"response.output_item.added","item":{"type":"reasoning","id":"rs_1"}}',
      'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_1"}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_3"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    const parts: { type: string; id?: string }[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || typeof value !== "object" || !("type" in value)) continue;
      const v = value as { type: string; id?: string };
      if (
        v.type === "reasoning-start" ||
        v.type === "reasoning-end" ||
        v.type === "text-start"
      ) {
        parts.push({ type: v.type, id: v.id });
      }
    }

    const textStartIdx = parts.findIndex((p) => p.type === "text-start");
    const rsStartIdx = parts.findIndex(
      (p) => p.type === "reasoning-start" && p.id === "rs_1",
    );
    const rsEndIdx = parts.findIndex(
      (p) => p.type === "reasoning-end" && p.id === "rs_1",
    );
    expect(textStartIdx).toBeGreaterThanOrEqual(0);
    expect(rsStartIdx).toBeGreaterThanOrEqual(0);
    expect(rsEndIdx).toBeGreaterThan(rsStartIdx);
    expect(rsStartIdx).toBeGreaterThan(textStartIdx);
  });

  it("emits reasoning summary deltas without synthetic status text", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_reasoning_delta"}}',
      'data: {"type":"response.output_item.added","item":{"type":"reasoning","id":"rs_delta"}}',
      'data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_delta","delta":"I will inspect the request."}',
      'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_delta"}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_reasoning_delta"}}',
      "data: [DONE]",
    ]);

    const { reasoning } = await collectStreamTextAndReasoning(
      createResponsesSseToV4Stream(body, { warnings: [] }),
    );

    expect(reasoning.rs_delta).toBe("I will inspect the request.");
  });

  it("emits reasoning from completed item summary when deltas are absent", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_reasoning_done"}}',
      'data: {"type":"response.output_item.added","item":{"type":"reasoning","id":"rs_done"}}',
      'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_done","summary":[{"type":"summary_text","text":"I checked the structured summary."}]}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_reasoning_done"}}',
      "data: [DONE]",
    ]);

    const { reasoning } = await collectStreamTextAndReasoning(
      createResponsesSseToV4Stream(body, { warnings: [] }),
    );

    expect(reasoning.rs_done).toBe("I checked the structured summary.");
  });

  it("ignores non-summary text fields in completed reasoning items", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_reasoning_shape"}}',
      'data: {"type":"response.output_item.added","item":{"type":"reasoning","id":"rs_shape"}}',
      'data: {"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_shape","summary":[{"type":"metadata","text":"contain"},{"type":"summary_text","text":"I created the final answer."}]}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_reasoning_shape"}}',
      "data: [DONE]",
    ]);

    const { reasoning } = await collectStreamTextAndReasoning(
      createResponsesSseToV4Stream(body, { warnings: [] }),
    );

    expect(reasoning.rs_shape).toBe("I created the final answer.");
  });

  it("awaits async onResponseCompleted before emitting finish", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_gate"}}',
      'data: {"type":"response.output_text.delta","delta":"Hi"}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_gate"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, {
      warnings: [],
      onResponseCompleted: async (id) => {
        expect(id).toBe("resp_gate");
        order.push("cb-start");
        await gate;
        order.push("cb-end");
      },
    });

    const reader = stream.getReader();
    const consumer = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (
          value &&
          typeof value === "object" &&
          "type" in value &&
          (value as { type: string }).type === "finish"
        ) {
          order.push("finish");
          break;
        }
      }
    })();

    await vi.waitFor(() => {
      expect(order).toContain("cb-start");
    });
    expect(order).not.toContain("finish");

    release();
    await consumer;

    expect(order).toEqual(["cb-start", "cb-end", "finish"]);
  });

  it("awaits async onResponseStarted before processing response.completed", async () => {
    const order: string[] = [];
    let releaseStart!: () => void;
    const startGate = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });

    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_start_gate"}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_start_gate"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, {
      warnings: [],
      onResponseStarted: async () => {
        order.push("started-begin");
        await startGate;
        order.push("started-end");
      },
      onResponseCompleted: async () => {
        order.push("completed");
      },
    });

    const reader = stream.getReader();
    const consumer = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (
          value &&
          typeof value === "object" &&
          "type" in value &&
          (value as { type: string }).type === "finish"
        ) {
          order.push("finish");
          break;
        }
      }
    })();

    await vi.waitFor(() => {
      expect(order).toContain("started-begin");
    });
    expect(order).not.toContain("completed");

    releaseStart();
    await consumer;

    expect(order).toEqual([
      "started-begin",
      "started-end",
      "completed",
      "finish",
    ]);
  });

  it("invokes onResponseCompleted with last response id when completion payload omits id", async () => {
    const completedIds: string[] = [];

    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_tail_id"}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed"}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, {
      warnings: [],
      onResponseCompleted: async (id) => {
        completedIds.push(id);
      },
    });

    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "finish"
      ) {
        break;
      }
    }

    expect(completedIds).toEqual(["resp_tail_id"]);
  });

  it("emits image generation tool results as transient markdown image text", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_image"}}',
      'data: {"type":"response.output_text.delta","delta":"Here is the image:"}',
      'data: {"type":"response.output_item.done","item":{"type":"function_call_output","output":{"status":"ok","imageUrl":"https://example.com/generated.png"}}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_image"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).toContain("Here is the image:");
    expect(text).toContain(
      "![Generated image](https://example.com/generated.png)",
    );
  });

  it("passes JSON-shaped assistant text through unchanged", async () => {
    const text = JSON.stringify({
      action: "dalle.text2im",
      action_input: '{"prompt":"A fox"}',
      thought: "Return this JSON literally.",
    });
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_json_literal"}}',
      `data: ${JSON.stringify({
        type: "response.output_text.delta",
        delta: text,
      })}`,
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_json_literal"}}',
      "data: [DONE]",
    ]);

    const result = await collectStreamTextAndReasoning(
      createResponsesSseToV4Stream(body, { warnings: [] }),
    );

    expect(result.text).toBe(text);
    expect(result.reasoning).toEqual({});
  });

  it("emits data image tool results for live preview", async () => {
    const dataUrl = "data:image/png;base64,aGVsbG8=";
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_data_image"}}',
      `data: {"type":"response.output_item.done","item":{"type":"function_call_output","output":{"status":"ok","imageUrl":"${dataUrl}"}}}`,
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_data_image"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).toContain(`![Generated image](${dataUrl})`);
  });

  it("does not emit non-previewable image URL strings", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_invalid_image"}}',
      'data: {"type":"response.output_item.done","item":{"type":"function_call_output","output":{"status":"ok","imageUrl":"not-a-url"}}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_invalid_image"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).not.toContain("![Generated image]");
    expect(text).not.toContain("not-a-url");
  });

  it("does not inject image markdown when assistant streams JSON text containing imageUrl", async () => {
    const jsonLine =
      '{"imageUrl":"https://example.com/structured-reply.json","answer":42}';
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_json_assistant"}}',
      `data: ${JSON.stringify({
        type: "response.output_text.delta",
        delta: jsonLine,
      })}`,
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_json_assistant"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).toContain(jsonLine);
    expect(text).not.toContain("![Generated image]");
  });

  it("does not inject image markdown for message output_item.done with JSON in output_text", async () => {
    const jsonLine =
      '{"imageUrl":"https://example.com/not-a-generated-preview.png"}';
    const item = {
      type: "message",
      id: "msg_json",
      role: "assistant",
      content: [{ type: "output_text", text: jsonLine }],
    };
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_msg_item"}}',
      `data: {"type":"response.output_item.done","item":${JSON.stringify(item)}}`,
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_msg_item"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).not.toContain("![Generated image]");
    expect(text).not.toContain("not-a-generated-preview.png");
  });

  it("emits image generation tool results when output is a JSON string", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_image_string"}}',
      'data: {"type":"response.output_item.done","item":{"type":"function_call_output","output":"{\\"status\\":\\"ok\\",\\"imageUrl\\":\\"https://example.com/generated-string.png\\"}"}}',
      "event: response.completed",
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_image_string"}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(text).toContain(
      "![Generated image](https://example.com/generated-string.png)",
    );
  });

  it("emits the same image URL again for distinct output items", async () => {
    const body = encodeSse([
      "event: response.created",
      'data: {"type":"response.created","response":{"id":"resp_reused_image"}}',
      'data: {"type":"response.output_item.done","item":{"id":"item_1","type":"function_call_output","output":{"imageUrl":"https://example.com/reused.png"}}}',
      'data: {"type":"response.output_item.done","item":{"id":"item_2","type":"function_call_output","output":{"imageUrl":"https://example.com/reused.png"}}}',
      'data: {"type":"response.completed","status":"completed","response":{"id":"resp_reused_image","output":[{"imageUrl":"https://example.com/reused.png"}]}}',
      "data: [DONE]",
    ]);

    const stream = createResponsesSseToV4Stream(body, { warnings: [] });
    const reader = stream.getReader();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        (value as { type: string }).type === "text-delta"
      ) {
        text += (value as { delta?: string }).delta ?? "";
      }
    }

    expect(
      text.match(/!\[Generated image\]\(https:\/\/example\.com\/reused\.png\)/g)
        ?.length,
    ).toBe(2);
  });
});
