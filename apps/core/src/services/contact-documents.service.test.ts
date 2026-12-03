import { describe, expect, it } from "vitest";
import {
  contactMentionHref,
  mentionsContact,
} from "./contact-documents.service";

const ID = "01a23bba-0947-72fa-8ae8-a408dda27b57";
const HREF = contactMentionHref(ID);

describe("mentionsContact", () => {
  it("finds an @ mention link, also with escaped brackets in the name", () => {
    expect(mentionsContact(`Met [@Ada](${HREF}) today.`, ID)).toBe(true);
    expect(mentionsContact(`Ask [@Ada \\[CEO\\]](${HREF}).`, ID)).toBe(true);
    expect(mentionsContact(`- [ ] call [@Ada](${HREF})`, ID)).toBe(true);
  });

  it("ignores code, bare URLs, links without @ and other contacts", () => {
    expect(mentionsContact(`Use \`[@Ada](${HREF})\` to tag.`, ID)).toBe(false);
    expect(mentionsContact(`\`\`\`\n[@Ada](${HREF})\n\`\`\``, ID)).toBe(false);
    expect(mentionsContact(`    [@Ada](${HREF})`, ID)).toBe(false);
    expect(mentionsContact(`See ${HREF} and [Ada](${HREF}).`, ID)).toBe(false);
    expect(mentionsContact(`[@Ada](${contactMentionHref("other")})`, ID)).toBe(
      false,
    );
  });
});
