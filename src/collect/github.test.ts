import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { bodyAt, fetchCommitParents, fetchPullRequestAt, GitHubError, titleAt } from "./github.ts";

// As GitHub returns them: newest first, and the original dated when the PR was opened.
const edits = [
  { editedAt: "2026-01-05T10:30:00Z", body: "third" },
  { editedAt: "2026-01-05T10:04:00Z", body: "second" },
  { editedAt: "2026-01-05T09:00:00Z", body: "first" },
];

describe("bodyAt", () => {
  test("picks the version in effect at that time", () => {
    assert.equal(bodyAt("third", edits, "2026-01-05T09:58:00Z"), "first");
    assert.equal(bodyAt("third", edits, "2026-01-05T10:04:00Z"), "second");
    assert.equal(bodyAt("third", edits, "2026-01-05T10:29:59Z"), "second");
    assert.equal(bodyAt("third", edits, "2026-01-06T00:00:00Z"), "third");
  });

  test("doesn't depend on the order of the history", () => {
    assert.equal(bodyAt("third", [...edits].reverse(), "2026-01-05T10:05:00Z"), "second");
  });

  test("a description never edited has no history: the current one is the original", () => {
    assert.equal(bodyAt("only", [], "2026-01-05T09:58:00Z"), "only");
  });

  test("refuses a time before every version, instead of guessing", () => {
    assert.throws(() => bodyAt("third", edits, "2026-01-05T08:00:00Z"), GitHubError);
  });
});

test("titleAt undoes the renames made after that time", () => {
  const changes = [
    { at: "2026-01-05T11:00:00Z", previousTitle: "B" },
    { at: "2026-01-05T10:00:00Z", previousTitle: "A" },
  ];
  assert.equal(titleAt("C", changes, "2026-01-05T09:00:00Z"), "A");
  assert.equal(titleAt("C", changes, "2026-01-05T10:30:00Z"), "B");
  assert.equal(titleAt("C", changes, "2026-01-05T12:00:00Z"), "C");
  assert.equal(titleAt("C", [], "2026-01-05T09:00:00Z"), "C");
});

describe("fetchPullRequestAt", () => {
  const answer = (pr: unknown) => () => JSON.stringify({ data: { repository: { pullRequest: pr } } });
  const pr = {
    title: "Now fixed",
    body: "third",
    createdAt: "2026-01-05T09:00:00Z",
    userContentEdits: { totalCount: 3, nodes: edits.map((e) => ({ editedAt: e.editedAt, diff: e.body })) },
    timelineItems: { filteredCount: 1, nodes: [{ createdAt: "2026-01-05T10:10:00Z", previousTitle: "Round totals" }] },
  };

  test("returns the title and description as they were", () => {
    assert.deepEqual(fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(pr)), {
      number: 7,
      title: "Round totals",
      body: "first",
    });
  });

  test("passes the repo and number to gh as separate values", () => {
    let seen: string[] = [];
    fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", (args) => {
      seen = args;
      return answer(pr)();
    });
    assert.deepEqual(seen.slice(0, 2), ["api", "graphql"]);
    assert.ok(seen.includes("owner=example-org") && seen.includes("name=shop") && seen.includes("number=7"));
  });

  test("refuses a history it can't see all of, or whose text is gone", () => {
    const more = { ...pr, userContentEdits: { ...pr.userContentEdits, totalCount: 101 } };
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(more)), /more edits/);
    const renames = { ...pr, timelineItems: { ...pr.timelineItems, filteredCount: 101 } };
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(renames)), /more edits/);
    // GitHub's totalCount there counts every timeline event, not only renames: it isn't the limit.
    const busy = { ...pr, timelineItems: { ...pr.timelineItems, totalCount: 500 } };
    assert.equal(fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(busy)).title, "Round totals");
    const gone = { ...pr, userContentEdits: { totalCount: 3, nodes: [...pr.userContentEdits.nodes.slice(0, 2), { editedAt: "2026-01-05T09:00:00Z", diff: null }] } };
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(gone)), /no longer keeps/);
  });

  test("refuses a PR opened after the time, a missing PR, a failed gh and a bad repo name", () => {
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T08:00:00Z", answer(pr)), /opened after/);
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", answer(null)), /has no PR 7/);
    assert.throws(
      () =>
        fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", () => {
          throw new Error("gh: not signed in");
        }),
      /gh couldn't read PR 7/,
    );
    assert.throws(() => fetchPullRequestAt("shop", 7, "2026-01-05T09:58:00Z", answer(pr)), GitHubError);
  });
});

describe("fetchCommitParents", () => {
  const sha = "c".repeat(40);
  test("returns the commit's parents, asking gh for that one commit", () => {
    let seen: string[] = [];
    const parents = fetchCommitParents("example-org/shop", sha, (args) => {
      seen = args;
      return JSON.stringify({ sha, parents: [{ sha: "b".repeat(40) }, { sha: "a".repeat(40) }] });
    });
    assert.deepEqual(parents, ["b".repeat(40), "a".repeat(40)]);
    assert.deepEqual(seen, ["api", `repos/example-org/shop/git/commits/${sha}`]);
  });

  test("refuses anything that isn't a repo name and a full commit id, before calling gh", () => {
    let calls = 0;
    const counted = () => {
      calls += 1;
      return JSON.stringify({ parents: [{ sha }] });
    };
    assert.throws(() => fetchCommitParents("example-org/shop/../../user", sha, counted), GitHubError);
    assert.throws(() => fetchCommitParents("example-org/shop", "main", counted), GitHubError);
    assert.throws(() => fetchCommitParents("example-org/shop", `${sha}?x=1`, counted), GitHubError);
    assert.equal(calls, 0);
  });

  test("a commit GitHub no longer has, or an answer with no parents, is an error", () => {
    // As execFileSync fails: the message is the command, and gh's own words are in stderr.
    const failing = (stderr: string) => () => {
      throw Object.assign(new Error(`Command failed: gh api repos/example-org/shop/git/commits/${sha}`), { stderr, status: 1 });
    };
    assert.throws(() => fetchCommitParents("example-org/shop", sha, failing("gh: Not Found (HTTP 404)\n")), {
      message: `gh couldn't read commit cccccccccccc of example-org/shop: gh: Not Found (HTTP 404)`,
    });
    assert.throws(() => fetchPullRequestAt("example-org/shop", 7, "2026-01-05T09:58:00Z", failing("\nTo get started with GitHub CLI, please run:  gh auth login\n")), {
      message: "gh couldn't read PR 7 of example-org/shop: To get started with GitHub CLI, please run:  gh auth login",
    });
    const absent = () => {
      throw Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" });
    };
    assert.throws(() => fetchCommitParents("example-org/shop", sha, absent), /: the gh command isn't installed$/);
    assert.throws(() => fetchCommitParents("example-org/shop", sha, () => "{}"), /it has no parents/);
  });
});
