import cmo from "../../messages/cmo.en.json" with { type: "json" };

export type CmoMessageKey = keyof typeof cmo;

/**
 * CMO.xyz's words, English for now. Its own file, so a CMO view bundles none
 * of Sokosumi's (ADR 0088). Fills `{name}` placeholders from `values`.
 */
export function ct(
  key: CmoMessageKey,
  values: Record<string, string | number> = {},
): string {
  return cmo[key].replace(/\{(\w+)\}/g, (placeholder, name: string) =>
    name in values ? String(values[name]) : placeholder,
  );
}
