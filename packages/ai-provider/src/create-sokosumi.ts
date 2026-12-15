import {
  createSokosumiLanguageModel,
  type SokosumiLanguageModel,
} from "./sokosumi-language-model.js";

interface SokosumiProvider {
  (modelId: string | null): SokosumiLanguageModel;
  languageModel: (modelId: string | null) => SokosumiLanguageModel;
}

export function createSokosumi(): SokosumiProvider {
  function factory(modelId: string | null): SokosumiLanguageModel {
    return createSokosumiLanguageModel(modelId);
  }
  factory.languageModel = factory;
  return factory as SokosumiProvider;
}
