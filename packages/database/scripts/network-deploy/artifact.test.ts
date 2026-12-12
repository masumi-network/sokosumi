import { expect, it } from "vitest";
import { releaseArtifact, roles, verifyArtifact } from "./artifact.js";
import { childEnvironment } from "./child.js";

it("admits the committed release artifact with one baseline per role", async () => {
  if (!releaseArtifact) throw Error("no release artifact");
  for (const role of roles)
    expect(releaseArtifact.roles[role].migrations).toHaveLength(1);
  const environment = (role: (typeof roles)[number]) =>
    childEnvironment(
      {
        role,
        transport: "tls",
        prismaUrl:
          "postgresql://deploy@db.example.invalid/sokosumi?sslmode=verify-full",
      },
      "release",
    );
  expect(
    await verifyArtifact(releaseArtifact, {
      shared: environment("shared"),
      mainnet: environment("mainnet"),
      preprod: environment("preprod"),
    }),
  ).toEqual(releaseArtifact);
});
