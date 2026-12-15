import { inputSchemaSchema } from "@sokosumi/masumi/schemas";
import { describe, expect, it } from "vitest";
import type { CoworkerOption } from "@/lib/types/coworker";
import {
  describeAgentInputs,
  isTaskOnlyCoworker,
  pickBriefAgentId,
} from "./agent-brief";

describe("pickBriefAgentId", () => {
  const known = new Set(["logo-agent", "seo-agent"]);

  it("returns the one known agent the description mentions", () => {
    expect(pickBriefAgentId("@logo-agent make a logo", known)).toBe(
      "logo-agent",
    );
  });

  it("ignores repeats and mentions that are not agents", () => {
    expect(
      pickBriefAgentId("@logo-agent with @someone, then @logo-agent", known),
    ).toBe("logo-agent");
  });

  it("returns null for no agent or several agents", () => {
    expect(pickBriefAgentId("make a logo", known)).toBeNull();
    expect(pickBriefAgentId("@logo-agent and @seo-agent", known)).toBeNull();
  });
});

describe("describeAgentInputs", () => {
  it("splits required from optional, drops notes, and keeps options", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        { id: "note", type: "none", name: "Read me" },
        { id: "secret", type: "hidden", name: "Run id", data: { value: "x" } },
        {
          id: "brand",
          type: "string",
          name: "Brand name",
          data: { description: "Text in the logo", placeholder: "Fern" },
        },
        { id: "slogan", type: "string", name: "Slogan" },
        {
          id: "style",
          type: "option",
          name: "Style",
          data: { values: ["Minimal", "Playful"], placeholder: "Pick one" },
          validations: [{ validation: "optional", value: "true" }],
        },
        {
          id: "tags",
          type: "multiselect",
          name: "Tags",
          data: { values: ["a", "b", "c", "d", "e"] },
          validations: [{ validation: "optional", value: "true" }],
        },
      ],
    });

    const inputs = describeAgentInputs(schema);

    expect(inputs.required.map((input) => input.id)).toEqual([
      "brand",
      "slogan",
    ]);
    expect(inputs.required[0]?.hint).toBe("Text in the logo");
    expect(inputs.optional.map((input) => input.id)).toEqual(["style", "tags"]);
    expect(inputs.optional[0]).toMatchObject({
      hint: null,
      inlineOptions: ["Minimal", "Playful"],
      isMultiple: false,
    });
    expect(inputs.optional[1]).toMatchObject({
      inlineOptions: [],
      options: ["a", "b", "c", "d", "e"],
      isMultiple: true,
    });
  });

  it("reads grouped schemas", () => {
    const schema = inputSchemaSchema.parse({
      input_groups: [
        {
          id: "g",
          title: "Brand",
          input_data: [
            { id: "brand", type: "string", name: "Brand name" },
            { id: "slogan", type: "string", name: "Slogan" },
          ],
        },
      ],
    });

    expect(describeAgentInputs(schema).required[0]?.name).toBe("Brand name");
  });

  // Knight's schema, with its accept list where MIP-003 puts it.
  const knight = inputSchemaSchema.parse({
    input_data: [
      {
        id: "file",
        type: "file",
        name: "file",
        data: { outputFormat: "url" },
        validations: [{ validation: "accept", value: "image/,video/" }],
      },
      {
        id: "mediaType",
        type: "option",
        name: "mediaType",
        data: { values: ["image", "video"] },
      },
    ],
  });

  it("turns a file into an attach step and drops the choice the file answers", () => {
    expect(describeAgentInputs(knight)).toEqual({
      attachments: [
        {
          id: "file",
          kinds: ["image", "video"],
          name: null,
          isOptional: false,
        },
      ],
      required: [],
      optional: [],
    });
  });

  it("keeps a choice of image or video that is not about the file", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        {
          id: "photo",
          type: "file",
          name: "Photo",
          data: { outputFormat: "url" },
          validations: [{ validation: "accept", value: "image/,video/" }],
        },
        {
          id: "outputFormat",
          type: "option",
          name: "Output format",
          data: { values: ["image", "video"] },
        },
        {
          id: "outputFileType",
          type: "option",
          name: "Output file type",
          data: { values: ["image", "video"] },
        },
      ],
    });

    expect(
      describeAgentInputs(schema).required.map((input) => input.id),
    ).toEqual(["outputFormat", "outputFileType"]);
  });

  it("reads the accept list from data, where Knight sends it", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        {
          id: "file",
          type: "file",
          name: "file",
          data: { accept: "image/,video/", outputFormat: "url" },
        },
        {
          id: "mediaType",
          type: "option",
          name: "mediaType",
          data: { values: ["image", "video"] },
        },
      ],
    });

    const inputs = describeAgentInputs(schema);
    expect(inputs.attachments[0]?.kinds).toEqual(["image", "video"]);
    expect(inputs.required).toEqual([]);
  });

  it("names no kind when the accept list has one it cannot name", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        {
          id: "file",
          type: "file",
          name: "file",
          data: { outputFormat: "url" },
          validations: [{ validation: "accept", value: "image/*,.docx" }],
        },
        {
          id: "mediaType",
          type: "option",
          name: "mediaType",
          data: { values: ["image", "document"] },
        },
      ],
    });

    const inputs = describeAgentInputs(schema);
    expect(inputs.attachments[0]?.kinds).toEqual([]);
    expect(inputs.required.map((input) => input.id)).toEqual(["mediaType"]);
  });

  it("drops inputs Core says the Coworker infers, and optional ones with a default", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        { id: "topic", type: "string", name: "Topic" },
        { id: "language", type: "string", name: "Language" },
        {
          id: "tone",
          type: "text",
          name: "Tone",
          data: { default: "friendly" },
          validations: [{ validation: "optional", value: "true" }],
        },
        {
          id: "memeText",
          type: "textarea",
          name: "Meme Text",
          validations: [{ validation: "optional", value: "true" }],
        },
      ],
    });

    const inputs = describeAgentInputs(schema, new Set(["language"]));
    expect(inputs.required.map((input) => input.id)).toEqual(["topic"]);
    expect(inputs.optional.map((input) => input.id)).toEqual(["memeText"]);
  });
});

describe("describeAgentInputs on live schemas", () => {
  it("leaves the only free-text input to the description (Mass Image Generator)", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        { id: "info", type: "none", name: "Info" },
        {
          id: "prompt",
          type: "textarea",
          name: "Prompt",
          data: {
            placeholder: "Enter your image generation prompt here...",
            default: "",
          },
          validations: [{ validation: "optional", value: "true" }],
        },
      ],
    });

    expect(describeAgentInputs(schema)).toEqual({
      attachments: [],
      required: [],
      optional: [],
    });
  });

  it("keeps a lone free-text input that asks for a fact, not a prompt", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [{ id: "website", type: "string", name: "Website URL" }],
    });
    const subtitles = inputSchemaSchema.parse({
      input_data: [{ id: "subtitleText", type: "text", name: "Subtitle text" }],
    });

    expect(
      describeAgentInputs(schema).required.map((input) => input.id),
    ).toEqual(["website"]);
    expect(
      describeAgentInputs(subtitles).required.map((input) => input.id),
    ).toEqual(["subtitleText"]);
  });

  it("names a file by its input when it takes any file (Digital Mockup Generator)", () => {
    const schema = inputSchemaSchema.parse({
      input_data: [
        {
          id: "screenshot",
          type: "file",
          name: "Screenshot",
          data: { outputFormat: "url" },
          validations: null,
        },
      ],
    });

    expect(describeAgentInputs(schema).attachments).toEqual([
      { id: "screenshot", kinds: [], name: "Screenshot", isOptional: false },
    ]);
  });
});

describe("isTaskOnlyCoworker", () => {
  const coworker = (overrides: Partial<CoworkerOption>): CoworkerOption => ({
    id: "c",
    slug: "c",
    name: "C",
    image: "",
    vendor: {
      id: "v",
      name: "V",
      slug: "v",
      logos: { light: null, dark: null },
    },
    ...overrides,
  });

  it("is true only for a marketplace coworker with tasks and no chat", () => {
    expect(isTaskOnlyCoworker(coworker({ capabilities: ["tasks"] }))).toBe(
      true,
    );
    expect(
      isTaskOnlyCoworker(coworker({ capabilities: ["tasks", "chat"] })),
    ).toBe(false);
    expect(isTaskOnlyCoworker(coworker({ capabilities: [] }))).toBe(false);
    expect(
      isTaskOnlyCoworker(
        coworker({ kind: "sokoBot", capabilities: ["tasks"] }),
      ),
    ).toBe(false);
    expect(isTaskOnlyCoworker(null)).toBe(false);
  });
});
