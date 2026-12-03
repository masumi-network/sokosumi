import { describe, expect, it } from "vitest";

import { messagePathsInSource } from "./client-message-paths";

const NO_CONSTANTS = new Map<string, string>();

describe("messagePathsInSource", () => {
  it("narrows a namespace to the literal keys its translator reads", () => {
    const source = `
      const t = useTranslations("App.Tasks");
      return <p title={t.rich("NewTask.hint", {})}>{t("Detail.title")}</p>;
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Tasks.Detail.title",
      "App.Tasks.NewTask.hint",
    ]);
  });

  it("keeps a template key up to its last fixed segment", () => {
    const source = `
      const t = useTranslations("App.Tasks");
      return t(\`Priority.levels.\${level}\`);
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Tasks.Priority.levels",
    ]);
  });

  it("needs the whole namespace when the translator leaves the file", () => {
    const source = `
      const t = useTranslations("App.Tasks");
      return <Row t={t} label={t("Detail.title")} />;
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Tasks",
      "App.Tasks.Detail.title",
    ]);
  });

  it("needs the whole namespace for a computed key", () => {
    const source = `
      const t = useTranslations("App.Seo");
      return t(key);
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Seo",
    ]);
  });

  it("ignores hook dependency lists, types and comments", () => {
    const source = `
      // t is the copy for the badge
      const t = useTranslations("App.Header");
      type T = ReturnType<typeof t>;
      return useMemo(() => t("title"), [t, count]);
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Header.title",
    ]);
  });

  it("resolves a namespace held in a known constant", () => {
    const source = `const t = useTranslations(DESIGN_MD_NAMESPACE); t("save");`;

    expect(
      messagePathsInSource(
        source,
        new Map([["DESIGN_MD_NAMESPACE", "App.DesignMd"]]),
      ).paths,
    ).toEqual(["App.DesignMd.save"]);
  });

  it("reports a namespace it cannot resolve", () => {
    const source = `
      const t = useTranslations(namespace);
      const actions = useTranslations(\`\${namespace}.Actions\`);
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS)).toEqual({
      paths: [],
      unresolved: ["namespace", "`${namespace}.Actions`"],
    });
  });

  it("needs the fixed prefix of a template namespace whole", () => {
    const source =
      'const t = useTranslations(`App.Ads.newCampaign.ad.${MESSAGES[name]}`); t("label");';

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Ads.newCampaign.ad",
    ]);
  });

  it("reads both arms of a ternary key", () => {
    const source = `
      const t = useTranslations("App.Channels");
      return t(
        reordering ? "reorderPinnedDone" : "reorderPinned",
      );
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Channels.reorderPinned",
      "App.Channels.reorderPinnedDone",
    ]);
  });

  it("reads each use with the translator declared closest above it", () => {
    const source = `
      function Tools() {
        const t = useTranslations("App.Chat.tools");
        return t(name);
      }
      function Progress() {
        const t = useTranslations("App.Chat");
        return t("cancelling");
      }
    `;

    expect(messagePathsInSource(source, NO_CONSTANTS).paths).toEqual([
      "App.Chat.cancelling",
      "App.Chat.tools",
    ]);
  });
});
