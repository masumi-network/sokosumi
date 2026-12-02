import { describe, expect, it } from "vitest";
import {
  compactGitHubToolResult,
  normalizeGitHubSearchArgs,
} from "./github-tool-compact";
import { fitToolResult, TOOL_RESULT_MAX_CHARS } from "./tool-result-fit";

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected plain record");
  }
  return Object.fromEntries(Object.entries(value));
}

function expectArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error("Expected array");
  }
  return value;
}

function makeVerboseGitHubUser(login: string, id: number) {
  return {
    login,
    id,
    node_id: `MDQ6VXNlcj${id}`,
    avatar_url: `https://avatars.githubusercontent.com/u/${id}?v=4`,
    gravatar_id: "",
    url: `https://api.github.com/users/${login}`,
    html_url: `https://github.com/${login}`,
    followers_url: `https://api.github.com/users/${login}/followers`,
    following_url: `https://api.github.com/users/${login}/following{/other_user}`,
    gists_url: `https://api.github.com/users/${login}/gists{/gist_id}`,
    starred_url: `https://api.github.com/users/${login}/starred{/owner}{/repo}`,
    subscriptions_url: `https://api.github.com/users/${login}/subscriptions`,
    organizations_url: `https://api.github.com/users/${login}/orgs`,
    repos_url: `https://api.github.com/users/${login}/repos`,
    events_url: `https://api.github.com/users/${login}/events{/privacy}`,
    received_events_url: `https://api.github.com/users/${login}/received_events`,
    type: "User",
    site_admin: false,
  };
}

function makeVerboseRepo(owner: string, name: string) {
  const full = `${owner}/${name}`;
  return {
    id: 90123456,
    node_id: "R_kgDOBW9abc",
    name,
    full_name: full,
    private: true,
    owner: makeVerboseGitHubUser(owner, 42),
    html_url: `https://github.com/${full}`,
    description:
      "Sokosumi monorepo with web, core API, CLI, database packages, and native apps.",
    fork: false,
    url: `https://api.github.com/repos/${full}`,
    forks_url: `https://api.github.com/repos/${full}/forks`,
    keys_url: `https://api.github.com/repos/${full}/keys{/key_id}`,
    collaborators_url: `https://api.github.com/repos/${full}/collaborators{/collaborator}`,
    teams_url: `https://api.github.com/repos/${full}/teams`,
    hooks_url: `https://api.github.com/repos/${full}/hooks`,
    issue_events_url: `https://api.github.com/repos/${full}/issues/events{/number}`,
    events_url: `https://api.github.com/repos/${full}/events`,
    assignees_url: `https://api.github.com/repos/${full}/assignees{/user}`,
    branches_url: `https://api.github.com/repos/${full}/branches{/branch}`,
    tags_url: `https://api.github.com/repos/${full}/tags`,
    blobs_url: `https://api.github.com/repos/${full}/git/blobs{/sha}`,
    git_tags_url: `https://api.github.com/repos/${full}/git/tags{/sha}`,
    git_refs_url: `https://api.github.com/repos/${full}/git/refs{/sha}`,
    trees_url: `https://api.github.com/repos/${full}/git/trees{/sha}`,
    statuses_url: `https://api.github.com/repos/${full}/statuses/{sha}`,
    languages_url: `https://api.github.com/repos/${full}/languages`,
    stargazers_url: `https://api.github.com/repos/${full}/stargazers`,
    contributors_url: `https://api.github.com/repos/${full}/contributors`,
    subscribers_url: `https://api.github.com/repos/${full}/subscribers`,
    subscription_url: `https://api.github.com/repos/${full}/subscription`,
    commits_url: `https://api.github.com/repos/${full}/commits{/sha}`,
    git_commits_url: `https://api.github.com/repos/${full}/git/commits{/sha}`,
    comments_url: `https://api.github.com/repos/${full}/comments{/number}`,
    issue_comment_url: `https://api.github.com/repos/${full}/issues/comments{/number}`,
    contents_url: `https://api.github.com/repos/${full}/contents/{+path}`,
    compare_url: `https://api.github.com/repos/${full}/compare/{base}...{head}`,
    merges_url: `https://api.github.com/repos/${full}/merges`,
    archive_url: `https://api.github.com/repos/${full}/{archive_format}{/ref}`,
    downloads_url: `https://api.github.com/repos/${full}/downloads`,
    issues_url: `https://api.github.com/repos/${full}/issues{/number}`,
    pulls_url: `https://api.github.com/repos/${full}/pulls{/number}`,
    milestones_url: `https://api.github.com/repos/${full}/milestones{/number}`,
    notifications_url: `https://api.github.com/repos/${full}/notifications{?since,all,participating}`,
    labels_url: `https://api.github.com/repos/${full}/labels{/name}`,
    releases_url: `https://api.github.com/repos/${full}/releases{/id}`,
    deployments_url: `https://api.github.com/repos/${full}/deployments`,
    created_at: "2024-01-10T09:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    pushed_at: "2026-12-01T15:00:00Z",
    default_branch: "main",
    topics: ["typescript", "nextjs", "hono", "ai-agents"],
  };
}

function makeVerboseGitHubPr(index: number) {
  const number = 1001 + index;
  const author = index % 2 === 0 ? "patricktobler" : "codepat";
  const repo = makeVerboseRepo("masumi-network", "sokosumi");
  const baseUrl = `https://api.github.com/repos/masumi-network/sokosumi/pulls/${number}`;
  return {
    url: baseUrl,
    id: 2000000 + number,
    node_id: `PR_kwDOBW9_${number}`,
    html_url: `https://github.com/masumi-network/sokosumi/pull/${number}`,
    diff_url: `https://github.com/masumi-network/sokosumi/pull/${number}.diff`,
    patch_url: `https://github.com/masumi-network/sokosumi/pull/${number}.patch`,
    issue_url: `https://api.github.com/repos/masumi-network/sokosumi/issues/${number}`,
    number,
    state: "closed",
    locked: false,
    title: `fix(core): tighten worker retry handling for batch ${number}`,
    user: makeVerboseGitHubUser(author, 100 + index),
    body: [
      `## Summary\n\nFixes retry backoff and cleans up orphaned locks for batch ${number}.`,
      "Includes regression tests covering timeout recovery, idempotency keys, and structured error telemetry across all background queues.",
      "Additional notes: ".repeat(30),
    ].join("\n\n"),
    created_at: "2026-12-01T08:00:00Z",
    updated_at: "2026-12-01T14:30:00Z",
    closed_at: "2026-12-01T14:25:00Z",
    merged_at: "2026-12-01T14:25:00Z",
    merge_commit_sha: `abcdef0123456789abcdef0123456789abc${String(number).padStart(5, "0")}`,
    assignee: null,
    assignees: [],
    requested_reviewers: [makeVerboseGitHubUser("reviewer", 500)],
    requested_teams: [],
    labels: [
      {
        id: 1,
        node_id: "LA_1",
        url: "https://api.github.com/repos/masumi-network/sokosumi/labels/core",
        name: "core",
        color: "0e8a16",
        default: false,
        description: "Core API changes",
      },
      {
        id: 2,
        node_id: "LA_2",
        url: "https://api.github.com/repos/masumi-network/sokosumi/labels/bug",
        name: "bug",
        color: "d73a4a",
        default: true,
        description: "Something is not working",
      },
    ],
    milestone: null,
    draft: false,
    commits_url: `${baseUrl}/commits`,
    review_comments_url: `${baseUrl}/comments`,
    review_comment_url:
      "https://api.github.com/repos/masumi-network/sokosumi/pulls/comments{/number}",
    comments_url: `https://api.github.com/repos/masumi-network/sokosumi/issues/${number}/comments`,
    statuses_url: `https://api.github.com/repos/masumi-network/sokosumi/statuses/sha${number}`,
    head: {
      label: `masumi-network:fix/batch-${number}`,
      ref: `fix/batch-${number}`,
      sha: `11111111111111111111111111111111111${String(number).padStart(5, "0")}`,
      user: makeVerboseGitHubUser("masumi-network", 42),
      repo,
    },
    base: {
      label: "masumi-network:main",
      ref: "main",
      sha: "2222222222222222222222222222222222222222",
      user: makeVerboseGitHubUser("masumi-network", 42),
      repo,
    },
    _links: {
      self: { href: baseUrl },
      html: {
        href: `https://github.com/masumi-network/sokosumi/pull/${number}`,
      },
      issue: {
        href: `https://api.github.com/repos/masumi-network/sokosumi/issues/${number}`,
      },
      comments: {
        href: `https://api.github.com/repos/masumi-network/sokosumi/issues/${number}/comments`,
      },
      review_comments: { href: `${baseUrl}/comments` },
      review_comment: {
        href: "https://api.github.com/repos/masumi-network/sokosumi/pulls/comments{/number}",
      },
      commits: { href: `${baseUrl}/commits` },
      statuses: {
        href: `https://api.github.com/repos/masumi-network/sokosumi/statuses/sha${number}`,
      },
    },
    author_association: "MEMBER",
    auto_merge: null,
  };
}

function makeVerboseGitHubCommit(index: number) {
  const sha = `${String(index).padStart(8, "0")}abcdef0123456789abcdef0123456789`;
  return {
    sha,
    node_id: `C_kwDOBW9_${index}`,
    commit: {
      author: {
        name: "Patrick Tobler",
        email: "patrick@masumi.network",
        date: "2026-12-01T14:00:00Z",
      },
      committer: {
        name: "GitHub",
        email: "noreply@github.com",
        date: "2026-12-01T14:00:00Z",
      },
      message: `feat(core): ship commit ${index}\n\nDetailed commit notes explaining rollout checks and verification details. ${"extra detail ".repeat(30)}`,
      tree: {
        sha: "9999999999999999999999999999999999999999",
        url: "https://api.github.com/repos/masumi-network/sokosumi/git/trees/9999999999999999999999999999999999999999",
      },
      url: `https://api.github.com/repos/masumi-network/sokosumi/git/commits/${sha}`,
      comment_count: 0,
      verification: {
        verified: true,
        reason: "valid",
        signature: `-----BEGIN PGP SIGNATURE-----\n${"A".repeat(700)}\n-----END PGP SIGNATURE-----`,
        payload: `tree 9999\nauthor Patrick Tobler\n${"B".repeat(300)}`,
      },
    },
    url: `https://api.github.com/repos/masumi-network/sokosumi/commits/${sha}`,
    html_url: `https://github.com/masumi-network/sokosumi/commit/${sha}`,
    comments_url: `https://api.github.com/repos/masumi-network/sokosumi/commits/${sha}/comments`,
    author: makeVerboseGitHubUser("patricktobler", 7),
    committer: makeVerboseGitHubUser("web-flow", 19864447),
    parents: [
      {
        sha: "8888888888888888888888888888888888888888",
        url: "https://api.github.com/repos/masumi-network/sokosumi/commits/8888888888888888888888888888888888888888",
        html_url:
          "https://github.com/masumi-network/sokosumi/commit/8888888888888888888888888888888888888888",
      },
    ],
  };
}

describe("normalizeGitHubSearchArgs", () => {
  it("converts explicit timezone offsets in GitHub search date qualifiers to UTC Z without mutating input", () => {
    const input = {
      q: "repo:masumi-network/sokosumi is:pr is:merged merged:2026-12-01T00:00:00+01:00..2026-12-01T23:59:59+01:00",
      per_page: 50,
    };

    const result = normalizeGitHubSearchArgs(
      "GITHUB_FIND_PULL_REQUESTS",
      input,
    );

    expect(result).toEqual({
      q: "repo:masumi-network/sokosumi is:pr is:merged merged:2026-11-30T23:00:00Z..2026-12-01T22:59:59Z",
      per_page: 50,
    });
    expect(result).not.toBe(input);
    expect(input.q).toContain("+01:00");
  });

  it("supports all GitHub search slugs, query/q arg names, and all date qualifiers", () => {
    const slugs = [
      "GITHUB_FIND_PULL_REQUESTS",
      "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
      "GITHUB_SEARCH_COMMITS",
      "github_search_issues",
    ];
    for (const slug of slugs) {
      const normalized = normalizeGitHubSearchArgs(slug, {
        query: [
          "merged:>=2026-12-01T00:00:00+01:00",
          "created:<=2026-12-01T12:00:00-05:00",
          "updated:>2026-12-01T12:00:00+0530",
          "closed:<2026-12-01T08:00:00-0330",
          "pushed:2026-12-01T00:00+00:00..*",
          "committer-date:*..2026-12-01T23:59:59.999+01:00",
          "author-date:2026-12-01T00:30:00+01:00",
          "-merged:2026-12-01T01:00:00+01:00",
          "(created:2026-12-01T01:00:00+01:00)",
        ].join(" "),
      });
      expect(normalized.query).toBe(
        [
          "merged:>=2026-11-30T23:00:00Z",
          "created:<=2026-12-01T17:00:00Z",
          "updated:>2026-12-01T06:30:00Z",
          "closed:<2026-12-01T11:30:00Z",
          "pushed:2026-12-01T00:00:00Z..*",
          "committer-date:*..2026-12-01T22:59:59Z",
          "author-date:2026-11-30T23:30:00Z",
          "-merged:2026-12-01T00:00:00Z",
          "(created:2026-12-01T00:00:00Z)",
        ].join(" "),
      );
    }
  });

  it("preserves date-only values, already-UTC timestamps, and quoted substrings untouched", () => {
    const result = normalizeGitHubSearchArgs(
      "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
      {
        q: 'repo:acme/web merged:2026-12-01 created:2026-11-30T00:00:00Z..2026-12-01T23:59:59+01:00 "merged:2026-12-01T00:00:00+01:00" "escaped \\"created:2026-12-01T00:00:00+01:00\\""',
      },
    );

    expect(result.q).toBe(
      'repo:acme/web merged:2026-12-01 created:2026-11-30T00:00:00Z..2026-12-01T22:59:59Z "merged:2026-12-01T00:00:00+01:00" "escaped \\"created:2026-12-01T00:00:00+01:00\\""',
    );
  });

  it("leaves invalid calendar dates and impossible offsets untouched, while accepting real leap days", () => {
    const result = normalizeGitHubSearchArgs("GITHUB_FIND_PULL_REQUESTS", {
      q: [
        "merged:2026-02-31T00:00:00+01:00",
        "created:2026-02-29T00:00:00+01:00",
        "updated:2026-13-01T00:00:00+01:00",
        "closed:2026-12-01T24:00:00+01:00",
        "pushed:2026-12-01T12:00:00+25:00",
        "author-date:2026-12-01T12:00:00+01:60",
        "committer-date:2024-02-29T00:30:00+01:00",
      ].join(" "),
    });

    expect(result.q).toBe(
      [
        "merged:2026-02-31T00:00:00+01:00",
        "created:2026-02-29T00:00:00+01:00",
        "updated:2026-13-01T00:00:00+01:00",
        "closed:2026-12-01T24:00:00+01:00",
        "pushed:2026-12-01T12:00:00+25:00",
        "author-date:2026-12-01T12:00:00+01:60",
        "committer-date:2024-02-28T23:30:00Z",
      ].join(" "),
    );
  });

  it("does not touch non-search tool slugs", () => {
    const args = { q: "merged:2026-12-01T00:00:00+01:00" };
    expect(normalizeGitHubSearchArgs("GITHUB_LIST_PULL_REQUESTS", args)).toBe(
      args,
    );
    expect(normalizeGitHubSearchArgs("GMAIL_FETCH_EMAILS", args)).toBe(args);
  });
});

describe("compactGitHubToolResult", () => {
  it("compacts PR arrays across raw array, details, items, pull_requests, data, and nested wrapper shapes", () => {
    const rawPr = makeVerboseGitHubPr(0);
    const expected = {
      number: 1001,
      title: "fix(core): tighten worker retry handling for batch 1001",
      state: "closed",
      draft: false,
      author: "patricktobler",
      merged_at: "2026-12-01T14:25:00Z",
      created_at: "2026-12-01T08:00:00Z",
      updated_at: "2026-12-01T14:30:00Z",
      closed_at: "2026-12-01T14:25:00Z",
      html_url: "https://github.com/masumi-network/sokosumi/pull/1001",
      labels: ["core", "bug"],
      base: "main",
      head: "fix/batch-1001",
      bodyPreview: expect.stringMatching(/^## Summary Fixes retry.*\.\.\.$/),
    };

    const rawCompact = compactGitHubToolResult("GITHUB_LIST_PULL_REQUESTS", [
      rawPr,
    ]);
    expect(rawCompact).toEqual([expected]);
    const bodyPreview = expectRecord(rawCompact[0]).bodyPreview;
    expect(typeof bodyPreview).toBe("string");
    expect(String(bodyPreview).length).toBeLessThanOrEqual(200);

    for (const key of ["details", "items", "pull_requests", "data"] as const) {
      expect(
        compactGitHubToolResult("GITHUB_LIST_PULL_REQUESTS", {
          [key]: [rawPr],
          next_page: 2,
        }),
      ).toEqual({
        [key]: [expected],
        next_page: 2,
      });
    }

    expect(
      compactGitHubToolResult("GITHUB_LIST_PULL_REQUESTS", {
        details: { items: [rawPr], page: 1 },
      }),
    ).toEqual({
      details: { items: [expected], page: 1 },
    });
  });

  it("compacts search items while preserving total_count, incomplete_results, pagination, and pull_request metadata", () => {
    const searchPr = {
      number: 8867,
      title: "feat(soko-bot): harden runtime follow-ups",
      state: "closed",
      draft: false,
      user: makeVerboseGitHubUser("patricktobler", 7),
      created_at: "2026-12-01T09:00:00Z",
      updated_at: "2026-12-01T13:00:00Z",
      closed_at: "2026-12-01T13:00:00Z",
      html_url: "https://github.com/masumi-network/sokosumi/pull/8867",
      labels: [{ name: "soko-bot" }],
      pull_request: {
        url: "https://api.github.com/repos/masumi-network/sokosumi/pulls/8867",
        merged_at: "2026-12-01T12:55:00Z",
      },
      body: "  Short   summary\nwith whitespace.  ",
      reactions: { url: "https://api.github.com/...", total_count: 3 },
      timeline_url: "https://api.github.com/...",
    };
    const searchIssue = {
      number: 8860,
      title: "Track nightly eval regressions",
      state: "open",
      user: makeVerboseGitHubUser("codepat", 8),
      html_url: "https://github.com/masumi-network/sokosumi/issues/8860",
      labels: [],
      body: "   ",
    };

    for (const slug of [
      "GITHUB_FIND_PULL_REQUESTS",
      "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS",
    ]) {
      const compacted = compactGitHubToolResult(slug, {
        total_count: 2,
        incomplete_results: false,
        next_page: 2,
        items: [searchPr, searchIssue],
      });

      expect(compacted).toEqual({
        total_count: 2,
        incomplete_results: false,
        next_page: 2,
        items: [
          {
            number: 8867,
            title: "feat(soko-bot): harden runtime follow-ups",
            state: "closed",
            draft: false,
            author: "patricktobler",
            merged_at: "2026-12-01T12:55:00Z",
            created_at: "2026-12-01T09:00:00Z",
            updated_at: "2026-12-01T13:00:00Z",
            closed_at: "2026-12-01T13:00:00Z",
            html_url: "https://github.com/masumi-network/sokosumi/pull/8867",
            labels: ["soko-bot"],
            bodyPreview: "Short summary with whitespace.",
            isPullRequest: true,
          },
          {
            number: 8860,
            title: "Track nightly eval regressions",
            state: "open",
            author: "codepat",
            html_url: "https://github.com/masumi-network/sokosumi/issues/8860",
          },
        ],
      });
    }

    expect(
      compactGitHubToolResult("GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS", {
        details: {
          total_count: 1,
          incomplete_results: false,
          items: [searchPr],
        },
      }),
    ).toEqual({
      details: {
        total_count: 1,
        incomplete_results: false,
        items: [
          expect.objectContaining({
            number: 8867,
            merged_at: "2026-12-01T12:55:00Z",
            isPullRequest: true,
          }),
        ],
      },
    });
  });

  it("compacts GITHUB_LIST_COMMITS and strips tree, parents, verification signatures, and *_url bloat", () => {
    const commitWithLogin = makeVerboseGitHubCommit(1);
    const commitWithoutUserObj = {
      sha: "fedcba9876543210fedcba9876543210fedcba98",
      commit: {
        author: { name: "Release Bot" },
        committer: { date: "2026-12-01T11:00:00Z" },
        message: "chore: release 1.2.3",
        tree: { sha: "0000", url: "https://api.github.com/..." },
        verification: { signature: "SIG" },
      },
      html_url: "https://github.com/masumi-network/sokosumi/commit/fedcba98",
      parents: [{ sha: "1111" }],
    };

    const compacted = compactGitHubToolResult("GITHUB_LIST_COMMITS", {
      details: [commitWithLogin, commitWithoutUserObj],
    });

    expect(compacted).toEqual({
      details: [
        {
          sha: commitWithLogin.sha,
          message: expect.stringMatching(
            /^feat\(core\): ship commit 1.*\.\.\.$/,
          ),
          author: "patricktobler",
          date: "2026-12-01T14:00:00Z",
          html_url: `https://github.com/masumi-network/sokosumi/commit/${commitWithLogin.sha}`,
        },
        {
          sha: "fedcba9876543210fedcba9876543210fedcba98",
          message: "chore: release 1.2.3",
          author: "Release Bot",
          date: "2026-12-01T11:00:00Z",
          html_url:
            "https://github.com/masumi-network/sokosumi/commit/fedcba98",
        },
      ],
    });
    const first = expectRecord(expectArray(compacted.details)[0]);
    expect(String(first.message).length).toBeLessThanOrEqual(240);
    expect(first).not.toHaveProperty("commit");
    expect(first).not.toHaveProperty("parents");
  });

  it("leaves GITHUB_GET_A_PULL_REQUEST and unrelated tools 100% untouched", () => {
    const fullPr = makeVerboseGitHubPr(0);
    expect(compactGitHubToolResult("GITHUB_GET_A_PULL_REQUEST", fullPr)).toBe(
      fullPr,
    );
    expect(compactGitHubToolResult("GMAIL_FETCH_EMAILS", fullPr)).toBe(fullPr);
  });

  it("fails safe on unrecognized items or unexpected payload shapes", () => {
    const weirdItem = { notice: "rate limited", code: 403 };
    const compacted = compactGitHubToolResult("GITHUB_LIST_PULL_REQUESTS", {
      details: [weirdItem, "raw-string", 42],
    });
    expect(compacted).toEqual({
      details: [weirdItem, "raw-string", 42],
    });

    const nonListPayload = { message: "Not Found" };
    expect(
      compactGitHubToolResult("GITHUB_LIST_PULL_REQUESTS", nonListPayload),
    ).toBe(nonListPayload);
  });

  it("compacts 60 realistic verbose GitHub PRs (~480 KB raw) under TOOL_RESULT_MAX_CHARS with zero omitted PRs through fitToolResult", () => {
    const rawPrs = Array.from({ length: 60 }, (_, index) =>
      makeVerboseGitHubPr(index),
    );
    const rawPayload = { details: rawPrs };
    const rawChars = JSON.stringify(rawPayload).length;
    expect(rawChars).toBeGreaterThan(450_000);

    const compacted = compactGitHubToolResult(
      "GITHUB_LIST_PULL_REQUESTS",
      rawPayload,
    );
    const compactedChars = JSON.stringify(compacted).length;
    expect(compactedChars).toBeLessThan(TOOL_RESULT_MAX_CHARS);

    const fitted = fitToolResult("read_integration_tool", compacted);
    expect(fitted).toEqual(compacted);
    expect(fitted).not.toHaveProperty("omitted");
    expect(fitted).not.toHaveProperty("preview");

    const details = expectArray(expectRecord(fitted).details);
    expect(details).toHaveLength(60);
    expect(details.map((pr) => expectRecord(pr).number)).toEqual(
      Array.from({ length: 60 }, (_, index) => 1001 + index),
    );
  });

  it("compacts 60 realistic verbose GitHub commits under TOOL_RESULT_MAX_CHARS with zero omitted commits through fitToolResult", () => {
    const rawCommits = Array.from({ length: 60 }, (_, index) =>
      makeVerboseGitHubCommit(index),
    );
    const rawPayload = { commits: rawCommits };
    expect(JSON.stringify(rawPayload).length).toBeGreaterThan(150_000);

    const compacted = compactGitHubToolResult(
      "GITHUB_LIST_COMMITS",
      rawPayload,
    );
    expect(JSON.stringify(compacted).length).toBeLessThan(
      TOOL_RESULT_MAX_CHARS,
    );

    const fitted = fitToolResult("read_integration_tool", compacted);
    expect(fitted).toEqual(compacted);
    expect(expectArray(expectRecord(fitted).commits)).toHaveLength(60);
  });
});
