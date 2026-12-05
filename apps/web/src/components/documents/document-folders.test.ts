import { describe, expect, it } from "vitest";
import { documentFolders } from "./document-folders";

describe("documentFolders", () => {
  it("is empty for a file at the root of a personal workspace", () => {
    expect(documentFolders("drive/users/user-1/Roadmap.md")).toEqual([]);
  });

  it("is empty for a file at the root of an organization", () => {
    expect(documentFolders("drive/organizations/org-1/Plan.md")).toEqual([]);
  });

  it("keeps the folders between the owner and the file", () => {
    expect(
      documentFolders("drive/organizations/org-1/Clients/Acme/Brief.md"),
    ).toEqual(["Clients", "Acme"]);
  });

  it("is empty without a pathname", () => {
    expect(documentFolders(null)).toEqual([]);
  });
});
