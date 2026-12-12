// The brief uses English display names. Accept the same languages by code or
// their native names when an owner changes the brief in chat.
const english = new Intl.DisplayNames(["en"], { type: "language" });
const languages = new Map<string, string>();
for (const code of "ar bg bn ca cs da de el en es et fa fi fr he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv sw ta th tr uk ur vi zh".split(
  " ",
)) {
  const name = english.of(code)!;
  const native = new Intl.DisplayNames([code], { type: "language" }).of(code)!;
  for (const label of [name, native, code])
    languages.set(label.toLowerCase(), name);
}

export function cmoLanguageName(value: string): string | undefined {
  return languages.get(value.trim().toLowerCase());
}

// An explicit writing instruction overrides Core's site-language default.
// Never look for orders in the separate memo, source excerpts or dossier.
export function cmoRequestedLanguage(brief: string): string | undefined {
  let fallback: string | undefined;
  let requested: string | undefined;
  for (const line of brief.split("\n")) {
    const site = line.match(
      /^The website is written in [^:]+: set contentLanguage to ([^,.]+)/i,
    );
    if (site) fallback = site[1]?.trim();
    if (line.startsWith("What ") && line.includes("from the Brand Brain:"))
      continue;
    const ownerLine = line.replace(
      /^.*(?:The owner asked|The owner's correction|True instead|\b(?:yes|no)):\s*/i,
      "",
    );
    for (const sentence of ownerLine.split(
      /[.!?;]\s+|,\s+(?:but|instead)\s+/i,
    )) {
      const text = sentence
        .trim()
        .replace(/^(?:(?:can|could|would) you )?(?:please )?/i, "");
      const field = text.match(
        /^(?:set\s+)?(?:content\s*language|post language|language)\s*(?:is\s+|to\s+|[:=]\s*)["']?([\p{L}\p{M}]+)/iu,
      );
      const instruction = text.match(
        /^(?:(?:write|publish|post|create)\s+(?:(?:all|the|our|my|this|your|social|media|marketing|new|posts?|copy|calendar|strategy|titles|pillars|content|and|everything|only)\s+)*in|(?:posts|content|titles|pillar names) (?:must be |should be )?in|use|switch to)\s+([\p{L}\p{M}]+)/iu,
      );
      const label = field?.[1] ?? instruction?.[1];
      if (label && (field || label.length > 2))
        requested = cmoLanguageName(label) ?? requested;
    }
  }
  return requested ?? fallback;
}

export function cmoLanguageDirective(language: string): string {
  return `Required contentLanguage: ${language}. This overrides the website, research and memo language. Write every pillar name, title, brief, story, claim and offer action in ${language}. Keep explanations to the owner in their language. Preserve proper names and exact quotes.`;
}
