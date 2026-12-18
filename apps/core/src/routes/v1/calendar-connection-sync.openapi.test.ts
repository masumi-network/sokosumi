import { describe, expect, it } from "vitest";

import { getV1OpenApiDocument } from "./openapi-document.js";

describe("CalendarConnection.sync", () => {
  // Without the null branch the generated client transformer throws on the
  // Sokosumi calendar and web shows no connected calendar at all.
  it("keeps null in the v1 document", () => {
    expect(getV1OpenApiDocument().components?.schemas).toMatchObject({
      CalendarConnection: {
        properties: {
          sync: {
            anyOf: [
              { $ref: "#/components/schemas/CalendarSync" },
              { type: "null" },
            ],
          },
        },
      },
    });
  });
});
