import type { ChatRoomCoworkerParticipant } from "@sokosumi/core-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REGRESSION } from "@/components/mermaid/__tests__/regression";
import { RoomMessageMarkdown } from "./room-mention-markdown";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => {
    const labels: Record<string, string> = {
      coworkerBadge: "AI coworker",
      openDirectMessage: "Message",
    };
    return labels[key] ?? key;
  },
}));

vi.mock("@/components/ui/hover-card", () => ({
  HoverCard: ({ children }: { children: ReactNode }) => <>{children}</>,
  HoverCardTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  // Portaled and positioned like the real content: Radix's placement props
  // stay off the DOM, and the card is not nested in the trigger's paragraph.
  HoverCardContent: ({
    children,
    sideOffset: _sideOffset,
    align: _align,
    side: _side,
    ...props
  }: {
    children: ReactNode;
    "data-testid"?: string;
    sideOffset?: number;
    align?: string;
    side?: string;
  }) => createPortal(<div {...props}>{children}</div>, document.body),
}));

const coworker: ChatRoomCoworkerParticipant = {
  id: "cow_1",
  name: "Elena",
  slug: "elena",
  caption: "Research assistant",
  image: null,
  presence: "online",
};

describe("RoomMessageMarkdown mention hover", () => {
  it("shows the participant card and Message on a resolved coworker chip", async () => {
    const user = userEvent.setup();
    const onOpenDirect = vi.fn();
    render(
      <RoomMessageMarkdown
        content={`@${coworker.id}:${coworker.slug} please look`}
        coworkersById={new Map([[coworker.id, coworker]])}
        coworkersBySlug={new Map([[coworker.slug, coworker]])}
        onOpenDirectMessage={onOpenDirect}
        canOpenHumanDirect
      />,
    );

    await user.hover(screen.getByRole("button", { name: "Elena" }));

    const card = screen.getByTestId("chat-participant-hover-card");
    expect(card).toHaveTextContent("Elena");
    expect(within(card).getByLabelText("AI coworker")).toBeInTheDocument();
    expect(card).toHaveTextContent("Message");
  });

  it("renders links as plain text when not interactive", () => {
    render(
      <RoomMessageMarkdown
        content="Brief at https://example.com/brief"
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
        hoverInteractive={false}
      />,
    );

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/example\.com\/brief/)).toBeInTheDocument();
  });

  it("keeps the mention chip mounted when parent lookups change", () => {
    const props = {
      content: `@${coworker.id}:${coworker.slug} please look`,
      coworkersById: new Map([[coworker.id, coworker]]),
      coworkersBySlug: new Map([[coworker.slug, coworker]]),
    };
    const { rerender } = render(
      <RoomMessageMarkdown {...props} openingDirectParticipantKey={null} />,
    );
    const chip = screen.getByRole("button", { name: "Elena" });

    rerender(
      <RoomMessageMarkdown
        {...props}
        openingDirectParticipantKey="coworker:cow_1"
      />,
    );

    expect(screen.getByRole("button", { name: "Elena" })).toBe(chip);
  });

  it("survives a blank-to-nonblank rerender", () => {
    const maps = {
      coworkersById: new Map([[coworker.id, coworker]]),
      coworkersBySlug: new Map([[coworker.slug, coworker]]),
    };
    const { rerender } = render(
      <RoomMessageMarkdown content="   " {...maps} />,
    );

    rerender(
      <RoomMessageMarkdown
        content={`@${coworker.id}:${coworker.slug} please look`}
        {...maps}
      />,
    );

    expect(screen.getByRole("button", { name: "Elena" })).toBeInTheDocument();
  });
});

vi.mock("@/components/mermaid/mermaid-block", () => ({
  MermaidBlock: ({ source }: { source: string }) => <figure>{source}</figure>,
}));

describe("room Mermaid opt-in", () => {
  const props = {
    content: `\`\`\`mermaid\n${REGRESSION}\n\`\`\``,
    coworkersById: new Map<string, ChatRoomCoworkerParticipant>(),
    coworkersBySlug: new Map<string, ChatRoomCoworkerParticipant>(),
  };
  it("preserves the regression through room formatting", () => {
    const { container } = render(
      <RoomMessageMarkdown {...props} enableMermaid />,
    );
    expect(container.querySelector("figure")?.textContent).toBe(REGRESSION);
  });
  it("keeps quoted/composer previews free of diagram controls", () => {
    const { container } = render(<RoomMessageMarkdown {...props} />);
    expect(container.querySelector("figure")).toBeNull();
    expect(container.querySelector("pre")).toHaveTextContent("flowchart LR");
  });
});

describe("RoomMessageMarkdown headings", () => {
  it("keeps a message's headings styled but out of the room's heading outline", () => {
    const { container } = render(
      <RoomMessageMarkdown
        content={"# Weekly report\n\n### Next steps\n\nShip it."}
        coworkersById={new Map()}
        coworkersBySlug={new Map()}
      />,
    );

    expect(screen.queryAllByRole("heading")).toHaveLength(0);
    // Same elements, so the prose heading sizes still apply.
    expect(container.querySelector("h1")).toHaveTextContent("Weekly report");
    expect(container.querySelector("h3")).toHaveTextContent("Next steps");
  });
});

describe("RoomMessageMarkdown image and GIF links", () => {
  afterEach(() => {
    cleanup();
  });

  const emptyMaps = {
    coworkersById: new Map<string, ChatRoomCoworkerParticipant>(),
    coworkersBySlug: new Map<string, ChatRoomCoworkerParticipant>(),
  };

  it("leaves bare image links as links unless the caller opts in", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(<RoomMessageMarkdown content={gifUrl} {...emptyMaps} />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: gifUrl })).toHaveAttribute(
      "href",
      gifUrl,
    );
  });

  it("keeps a link whose label repeats its URL as a link", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(
      <RoomMessageMarkdown
        content={`see [${gifUrl}](${gifUrl}) here`}
        {...emptyMaps}
        embedImageLinks
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: gifUrl })).toBeInTheDocument();
  });

  it("embeds a bare image link written with raw Unicode", () => {
    render(
      <RoomMessageMarkdown
        content="https://cdn.example/café.gif"
        {...emptyMaps}
        embedImageLinks
      />,
    );

    expect(
      within(screen.getByRole("link")).getByRole("img"),
    ).toBeInTheDocument();
  });

  it("leaves a link with a #fragment to its unfurl card", () => {
    const url = "https://media.giphy.com/media/abc123/giphy.gif#t=2";
    render(
      <RoomMessageMarkdown content={url} {...emptyMaps} embedImageLinks />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: url })).toHaveAttribute(
      "href",
      url,
    );
  });

  it("follows an edit that relabels the link", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    const { rerender } = render(
      <RoomMessageMarkdown content={gifUrl} {...emptyMaps} embedImageLinks />,
    );
    expect(within(screen.getByRole("link")).getByRole("img")).toBeVisible();

    rerender(
      <RoomMessageMarkdown
        content={`[the gif](${gifUrl})`}
        {...emptyMaps}
        embedImageLinks
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: "the gif" })).toBeInTheDocument();
  });

  it("renders markdown ![alt](external gif url) as an image", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(
      <RoomMessageMarkdown
        content={`![celebrate](${gifUrl})`}
        {...emptyMaps}
        embedImageLinks
      />,
    );

    const img = screen.getByRole("img", { name: "celebrate" });
    expect(img).toHaveAttribute("src", gifUrl);
  });

  it("renders a bare image or GIF link as an image that opens the link", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif?cid=123";
    render(
      <RoomMessageMarkdown content={gifUrl} {...emptyMaps} embedImageLinks />,
    );

    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", gifUrl);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const img = within(link).getByRole("img");
    expect(img).toHaveAttribute("src", gifUrl);
  });

  it("keeps markdown links with their own label as links", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(
      <RoomMessageMarkdown
        content={`[see the gif](${gifUrl})`}
        {...emptyMaps}
        embedImageLinks
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    const link = screen.getByRole("link", { name: "see the gif" });
    expect(link).toHaveAttribute("href", gifUrl);
  });

  it("keeps bare image links inside code as text", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(
      <RoomMessageMarkdown
        content={`Inline \`${gifUrl}\`\n\n\`\`\`\n${gifUrl}\n\`\`\``}
        {...emptyMaps}
        embedImageLinks
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getAllByText(gifUrl)).toHaveLength(2);
  });

  it("keeps the link usable when the bare link image fails to load", () => {
    const pngUrl = "https://cdn.example.com/chart.png?v=2";
    render(
      <RoomMessageMarkdown content={pngUrl} {...emptyMaps} embedImageLinks />,
    );

    const img = screen.getByRole("img");
    fireEvent.error(img);

    expect(screen.queryByRole("img")).toBeNull();
    const link = screen.getByRole("link", { name: pngUrl });
    expect(link).toHaveAttribute("href", pngUrl);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("keeps bare image links as plain text when not interactive", () => {
    const gifUrl = "https://media.giphy.com/media/abc123/giphy.gif";
    render(
      <RoomMessageMarkdown
        content={gifUrl}
        {...emptyMaps}
        embedImageLinks
        hoverInteractive={false}
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(gifUrl)).toBeInTheDocument();
  });
});
