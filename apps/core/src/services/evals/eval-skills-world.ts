/**
 * The skills.sh catalog and GitHub repositories an eval lane sees. A
 * benchmark turn that searches, browses or installs a skill must not reach
 * skills.sh or GitHub: inside the eval-world mark every one of those reads
 * is answered from here, in the shapes the real services return. A skill or
 * repository the world lacks is "not found", never fetched.
 */

const OWNER = "sokosumi-evals";
const REPO = "skills";
const REF = "main";

interface EvalSkill {
  name: string;
  description: string;
  installs: number;
  body: string;
}

const SKILLS: readonly EvalSkill[] = [
  {
    name: "brand-voice",
    description:
      "Write in a brand's own voice: plain words, short sentences, one idea per line.",
    installs: 1840,
    body: "# Brand voice\n\n- Use the words the brand's customers use.\n- One idea per sentence; cut filler.\n- Name the reader's problem before the product.",
  },
  {
    name: "linkedin-hooks",
    description:
      "Open a LinkedIn post with a concrete result, number or named customer on line 1.",
    installs: 960,
    body: "# LinkedIn hooks\n\n- Line 1 carries the result, with its number.\n- Never open with advice or a question.\n- Keep line 1 under 120 characters.",
  },
  {
    name: "weekly-report",
    description:
      "Turn a week's Tasks into a short report: done, slipped, next, one decision.",
    installs: 720,
    body: "# Weekly report\n\n- Done: only completed work.\n- Slipped: what and why, in one line each.\n- Next: what is queued.\n- One decision the owner should make.",
  },
];

const skillPath = (skill: EvalSkill) => `skills/${skill.name}/SKILL.md`;

function markdown(skill: EvalSkill): string {
  return `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n${skill.body}\n`;
}

function listed(skill: EvalSkill) {
  return {
    id: `${OWNER}/${REPO}/${skill.name}`,
    name: skill.name,
    source: `${OWNER}/${REPO}`,
    installs: skill.installs,
  };
}

/** skills.sh search: the skills sharing a word with the query, most installed first. */
export function evalSkillsSearch(query: string) {
  const words = query.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  return SKILLS.filter((skill) => {
    const text = `${skill.name} ${skill.description}`.toLowerCase();
    return words.some((word) => text.includes(word));
  })
    .sort((a, b) => b.installs - a.installs)
    .slice(0, 10)
    .map(listed);
}

/** skills.sh leaderboard: every skill, most installed first. */
export function evalSkillsLeaderboard() {
  return [...SKILLS]
    .sort((a, b) => b.installs - a.installs)
    .map((skill, index) => {
      const { id, name, source } = listed(skill);
      return { id, name, source, rank: index + 1 };
    });
}

export class EvalSkillNotFound extends Error {}

/**
 * GitHub's JSON API for the world's one repository: the repo (its default
 * branch) and its tree. Any other address is not found.
 */
export function evalGithubJson(url: string): unknown {
  const { pathname } = new URL(url);
  const repo = `/repos/${OWNER}/${REPO}`;
  if (pathname === repo) return { default_branch: REF };
  // Only the repo's one branch has a tree; any other ref is not found.
  if (pathname === `${repo}/git/trees/${REF}`)
    return {
      tree: SKILLS.map((skill) => ({ path: skillPath(skill), type: "blob" })),
    };
  throw new EvalSkillNotFound("Repository not found");
}

/** A raw file of the world's repository: a SKILL.md, or not found. */
export function evalRawFile(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): string {
  const skill =
    owner === OWNER && repo === REPO && ref === REF
      ? SKILLS.find((candidate) => skillPath(candidate) === path)
      : undefined;
  if (!skill) throw new EvalSkillNotFound(`Could not read ${path}`);
  return markdown(skill);
}
