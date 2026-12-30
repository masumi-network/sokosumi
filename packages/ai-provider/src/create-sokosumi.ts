import {
  createSokosumiLanguageModel,
  type SokosumiLanguageModel,
} from "./sokosumi-language-model.js";

export function createSokosumi(): (
  modelId: string | null,
) => SokosumiLanguageModel {
  return createSokosumiLanguageModel;
}
