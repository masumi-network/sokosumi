// The brief uses English display names. Accept the same languages by code or
// their native names when an owner changes the brief in chat.
const english = new Intl.DisplayNames(["en"], { type: "language" });
const german = new Intl.DisplayNames(["de"], { type: "language" });
const languages = new Map<string, { name: string; code: string }>();
for (const code of "ar bg bn ca cs da de el en es et fa fi fr he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv sw ta th tr uk ur vi zh".split(
  " ",
)) {
  const name = english.of(code)!;
  const native = new Intl.DisplayNames([code], { type: "language" }).of(code)!;
  for (const label of [name, native, german.of(code)!, code])
    languages.set(label.toLowerCase(), { name, code });
}

export function cmoLanguageName(value: string): string | undefined {
  return languages.get(value.trim().toLowerCase())?.name;
}

export function cmoLanguageCode(value: string): string | undefined {
  const label = value.trim().toLowerCase();
  return (
    languages.get(label)?.code ?? /^([a-z]{2})(?:-[a-z]{2})?$/.exec(label)?.[1]
  );
}

const languageField =
  /^(?:set\s+)?(?:content\s*language|post language|language)\s*(?:is\s+|to\s+|[:=]\s*)/i;
const writingCommand =
  /^(?:(?:write|publish|post|create)\s+(?:(?:all|the|our|my|this|your|social|media|marketing|new|posts?|copy|calendar|strategy|titles|pillars|content|and|everything|only)\s+)*in|(?:use|switch to)(?: the)?)\s+/i;
const contentSubject =
  /^(?:all )?(?:our )?(?:social (?:media )?)?(?:posts|marketing(?: copy| posts| content)?|copy|content|titles|pillar names) (?:(?:must|should) be (?:in )?|in )/i;
const germanCommand =
  /^(?:bitte )?(?:schreib(?:e|en)? (?:sie )?)?(?:(?:alle|die|unsere|den) )?(?:(?:alles|beiträge|posts|texte|inhalte|strategie|werbung|content) )?auf\s+/i;
const languagePrefixes = [
  languageField,
  writingCommand,
  contentSubject,
  germanCommand,
];

// An explicit writing instruction overrides Core's site-language default.
// Never look for orders in the separate memo, source excerpts or dossier.
export function cmoRequestedLanguage(brief: string): string | undefined {
  let requested: string | undefined;
  for (const line of brief.split("\n")) {
    const site = line.match(
      /^The website is written in ([^:]+): set contentLanguage to ([^,.]+)/i,
    );
    if (site) {
      // Core repeats the detected language here even without an owner request.
      const target = cmoLanguageName(site[2]!);
      if (target && target !== cmoLanguageName(site[1]!)) requested ??= target;
    }
    if (line.startsWith("What ") && line.includes("from the Brand Brain:"))
      continue;
    const ownerLine = line.replace(
      /^.*(?:The owner asked|The owner's correction|True instead|and added|the owner added|\b(?:yes|no|not sure)):\s*/i,
      "",
    );
    for (const sentence of ownerLine.split(
      /[.!?;]\s+|,\s+(?:but|instead)\s+/i,
    )) {
      const text = sentence
        .trim()
        .replace(/^(?:(?:can|could|would) you )?(?:please )?/i, "");
      const prefix = languagePrefixes.find((pattern) => pattern.test(text));
      if (!prefix) continue;
      const match = text
        .replace(prefix, "")
        .match(
          /^["']?([\p{L}\p{M}]+)["']?(\s+language)?(?:\s+(?:only|please|as (?:the |our )?(?:content |post )?language|for (?:all )?(?:our )?(?:social (?:media )?)?(?:posts|marketing(?: copy)?|copy|content|titles|the calendar)))?\s*(?:$|[.,!?;:])/iu,
        );
      const label = match?.[1];
      if (!label || (prefix !== languageField && label.length <= 2)) continue;
      if (label === "polish" && !match[2] && prefix !== languageField) continue;
      requested = cmoLanguageName(label) ?? requested;
    }
  }
  return requested;
}

export function cmoLanguageDirective(language: string): string {
  return `Required contentLanguage: ${language}. This overrides the website, research and memo language. Write every pillar name, title, brief, story, claim and offer action in ${language}. Keep explanations to the owner in their language. Preserve proper names and exact quotes.`;
}
