import { expect, it, vi } from "vitest";

vi.mock("../../(welcome)/home-page", () => ({
  default: () => <h1>Existing Home</h1>,
  generateMetadata: () => ({ title: "Home" }),
}));

import WelcomePage from "../../(welcome)/home-page";
import ChatHomePage, { generateMetadata } from "../page";

it("serves the existing Home and metadata at /chat", async () => {
  expect(ChatHomePage).toBe(WelcomePage);
  expect(await generateMetadata()).toEqual({ title: "Home" });
});
