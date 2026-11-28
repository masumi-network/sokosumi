import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ default: {} }));

import { runInEvalWorld } from "@/lib/evals/eval-world-context";
import {
  browseSkillsSh,
  discoverSkills,
  rawFile,
  SokoBotSkillError,
  searchSkillsSh,
} from "./soko-bot-skills.service";

const fetchMock = vi.fn();
const inLane = <T>(run: () => Promise<T>) => runInEvalWorld("ws-eval", run);

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("skills.sh and GitHub in an eval lane", () => {
  it("searches the fixed catalog, most installed first, without calling skills.sh", async () => {
    await expect(
      inLane(() => searchSkillsSh("linkedin hooks")),
    ).resolves.toEqual([
      {
        id: "sokosumi-evals/skills/linkedin-hooks",
        name: "linkedin-hooks",
        source: "sokosumi-evals/skills",
        installs: 960,
      },
    ]);
    await expect(
      inLane(() => searchSkillsSh("quantum zebra")),
    ).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("browses the fixed leaderboard", async () => {
    const page = await inLane(() => browseSkillsSh(0));
    expect(page.total).toBe(3);
    expect(page.items[0]).toEqual({
      id: "sokosumi-evals/skills/brand-voice",
      name: "brand-voice",
      source: "sokosumi-evals/skills",
      rank: 1,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discovers a catalog skill's SKILL.md as install_skill reads it", async () => {
    const found = await inLane(() =>
      discoverSkills({
        owner: "sokosumi-evals",
        repo: "skills",
        path: "skills/weekly-report",
      } as never),
    );
    expect(found.ref).toBe("main");
    expect(found.candidates).toEqual([
      {
        name: "weekly-report",
        description:
          "Turn a week's Tasks into a short report: done, slipped, next, one decision.",
        path: "skills/weekly-report/SKILL.md",
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed: an unknown repository or file is not found, and nothing is fetched", async () => {
    await expect(
      inLane(() =>
        discoverSkills({ owner: "vercel-labs", repo: "agent-skills" } as never),
      ),
    ).rejects.toThrow(new SokoBotSkillError("Repository not found"));
    await expect(
      inLane(() =>
        rawFile("sokosumi-evals", "skills", "main", "skills/nope/SKILL.md"),
      ),
    ).rejects.toThrow(SokoBotSkillError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a branch the repository does not have, in the tree and the raw file (Codex)", async () => {
    await expect(
      inLane(() =>
        discoverSkills({
          owner: "sokosumi-evals",
          repo: "skills",
          ref: "does-not-exist",
          path: "skills/weekly-report",
        } as never),
      ),
    ).rejects.toThrow(new SokoBotSkillError("Repository not found"));
    await expect(
      inLane(() =>
        rawFile(
          "sokosumi-evals",
          "skills",
          "does-not-exist",
          "skills/weekly-report/SKILL.md",
        ),
      ),
    ).rejects.toThrow(SokoBotSkillError);
    await expect(
      inLane(() =>
        rawFile(
          "sokosumi-evals",
          "skills",
          "main",
          "skills/weekly-report/SKILL.md",
        ),
      ),
    ).resolves.toContain("name: weekly-report");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("outside a lane, still asks skills.sh", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ skills: [] }), { status: 200 }),
    );
    await expect(searchSkillsSh("anything")).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
