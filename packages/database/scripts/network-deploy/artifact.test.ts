import { expect, it } from "vitest";
import { releaseArtifact, roles, verifyArtifact } from "./artifact.js";
import { baselineName } from "./check-baseline-source.js";
import { childEnvironment } from "./child.js";

it("admits the committed release artifact starting with each role’s baseline", async () => {
  if (!releaseArtifact) throw Error("no release artifact");
  for (const role of roles)
    expect(releaseArtifact.roles[role].migrations[0]?.name).toBe(baselineName);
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
