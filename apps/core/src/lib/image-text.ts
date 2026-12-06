import { generateText } from "ai";
import { rethrowAiGatewayFailure } from "@/lib/ai-gateway-budget";
import { aiGateway } from "@/lib/ai-gateway-purpose";

/** Small, cheap and good at reading print and handwriting in a picture. */
export const IMAGE_TEXT_MODEL = "google/gemini-3.8-flash";
const NO_TEXT = "NO_TEXT";
const TIMEOUT_MS = 60_000;

const SYSTEM = [
  "Copy all readable text in the image, word for word, in its own language.",
  "Keep the reading order and the line breaks. Plain text only: no Markdown, no rules, no heading marks.",
  "Do not describe the image, summarise, translate or add anything.",
  `If there is no readable text, answer exactly ${NO_TEXT}.`,
].join(" ");

/** A divider line (`---`, `***`, `___`): noise in search snippets. */
const RULE_LINE = /^\s*([-*_])(\s*\1){2,}\s*$/gm;

/** The text in an image, as plain text; empty when it has none. */
export async function readImageText(
  image: Uint8Array,
  mediaType: string,
): Promise<string> {
  const result = await generateText({
    telemetry: { functionId: "drive-image-text" },
    model: aiGateway().languageModel(IMAGE_TEXT_MODEL),
    system: SYSTEM,
    messages: [
      { role: "user", content: [{ type: "file", mediaType, data: image }] },
    ],
    maxOutputTokens: 8_000,
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(rethrowAiGatewayFailure);
  const text = result.text.replace(RULE_LINE, "").trim();
  return text === NO_TEXT ? "" : text;
}
