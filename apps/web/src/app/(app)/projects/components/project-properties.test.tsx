import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProjectPropertiesLine } from "@/app/projects/components/project-properties";

const LABELS = {
  title: "Properties",
  identifier: "Identifier",
  website: "Website",
  updated: "Updated",
  created: "Created",
};

describe("ProjectPropertiesLine", () => {
  it("pairs each value with its label as a term, label first", () => {
    render(
      <ProjectPropertiesLine
        labels={LABELS}
        identifier="SOK"
        websiteUrl="https://www.example.com/about"
        updatedAt="Today"
        updatedTitle="Today, 9:00 AM"
        createdAt="Yesterday"
        createdTitle="Yesterday, 11:56 PM"
      />,
    );

    expect(screen.getByLabelText("Properties").tagName).toBe("DL");
    const terms = screen.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(["Identifier", "Website", "Updated", "Created"]);

    for (const term of screen.getAllByRole("term")) {
      const row = term.parentElement as HTMLElement;
      expect(row.firstElementChild).toBe(term);
      // A <dl> row may hold only its <dt> and <dd>.
      expect([...row.children].map((child) => child.tagName)).toEqual([
        "DT",
        "DD",
      ]);
      expect(within(row).getByRole("definition")).toBeInTheDocument();
    }

    const link = screen.getByRole("link", { name: /example\.com/ });
    expect(link).toHaveAttribute("href", "https://www.example.com/about");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    // Truncation is recoverable: the full URL is on hover.
    expect(link).toHaveAttribute("title", "https://www.example.com/about");
    expect(screen.getByText("SOK")).toBeInTheDocument();
    // The dates leave the time to their titles.
    expect(screen.getByText("Today")).toHaveAttribute(
      "title",
      "Today, 9:00 AM",
    );
    expect(screen.getByText("Yesterday")).toHaveAttribute(
      "title",
      "Yesterday, 11:56 PM",
    );
  });

  it("drops the identifier row when the project has none", () => {
    render(
      <ProjectPropertiesLine
        labels={LABELS}
        identifier={null}
        websiteUrl="https://www.example.com/about"
        updatedAt="Today"
        createdAt="Yesterday"
      />,
    );

    expect(screen.queryByText("Identifier")).not.toBeInTheDocument();
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(
      ["Website", "Updated", "Created"],
    );
  });

  it("drops the website row when the project has none", () => {
    render(
      <ProjectPropertiesLine
        labels={LABELS}
        websiteUrl={null}
        updatedAt="Today"
        createdAt="Yesterday"
      />,
    );

    expect(screen.queryByText("Website")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(
      ["Updated", "Created"],
    );
  });
});
