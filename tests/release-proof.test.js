import { describe, expect, it } from "vitest";
import { findProof } from "../scripts/ci/release-proof.mjs";

const [release, base, head, tested, tree] = "abcde".split("").map(c => c.repeat(40));
const repo = "owner/DiveAtlas", repoId = 12;

function fixture() {
  const pr = { number: 7, merged_at: "today", merge_commit_sha: release, base: { ref: "main", repo: { id: repoId } },
    head: { sha: head, repo: { id: repoId } } };
  const job = { name: `Verify / Test ${tested}`, status: "completed", conclusion: "success" };
  function run(id, event, headSha, checked, ref, file = "verify") {
    return { id, event, head_sha: headSha, head_branch: event === "pull_request" ? "topic" : "main",
      repository: { id: repoId }, head_repository: { id: repoId }, path: `.github/workflows/${file}.yml`,
      run_attempt: 2, status: "completed", conclusion: "success",
      referenced_workflows: [{ ref, sha: checked, path: `${repo}/.github/workflows/check.yml@${checked}` }] };
  }
  const prRun = run(1, "pull_request", head, tested, "refs/pull/7/merge");
  const mainRun = run(2, "push", base, base, "refs/heads/main");
  const deployRun = run(3, "workflow_dispatch", release, release, "refs/heads/main", "deploy");
  const commit = { sha: tested, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] };
  const state = { runs: [prRun, mainRun], pr, prRun, mainRun, deployRun, commit, job, changedPolicy: "" };
  const input = {
    repo, repoId, sha: release, runId: 99, event: "push", before: base, forced: "false",
    git: (...args) => {
      if (args[0] === "diff") return state.changedPolicy;
      return { "HEAD^1": base, "HEAD^{tree}": tree }[args[1]];
    },
    api: path => {
      const { pathname, searchParams } = new URL(path, "https://example.test/");
      if (pathname === `/commits/${release}/pulls`) return [pr];
      if (pathname === `/git/commits/${tested}`) return commit;
      if (pathname === "/actions/runs/1/attempts/2/jobs") return { jobs: [job] };
      if (pathname === "/actions/runs/2/attempts/2/jobs") return { jobs: [{ status: "completed", conclusion: "success", name: `Verify / Test ${base}` }] };
      if (pathname === "/actions/runs/3/attempts/2/jobs") return { jobs: [{ status: "completed", conclusion: "success", name: `Verify / Test ${release}` }] };
      if (pathname.startsWith("/actions/workflows/")) return {
        workflow_runs: state.runs.filter(r => pathname === `/actions/workflows/${r.path.split("/").pop()}/runs` &&
          r.event === searchParams.get("event") && r.head_sha === searchParams.get("head_sha")),
      };
      throw new Error(`Unexpected request: ${path}`);
    },
  };
  return { ...state, state, input };
}

describe("release verification receipts", () => {
  it("reuses a verified base and its exact tested PR merge tree, not the PR head or final commit ID", () => {
    expect(findProof(fixture().input)).toContain("PR #7");
  });

  it.each([
    ["unverified base", f => f.runs.pop()],
    ["direct push", f => { f.pr.merge_commit_sha = head; }],
    ["multiple main commits pushed together", f => { f.input.before = head; }],
    ["force push", f => { f.input.forced = "true"; }],
    ["verification policy change", f => { f.state.changedPolicy = ".github/workflows/verify.yml"; }],
    ["changed merge contents", f => { f.commit.tree.sha = head; }],
    ["different tested base", f => { f.commit.parents[0].sha = release; }],
    ["stale PR revision", f => { f.commit.parents[1].sha = base; }],
    ["fork", f => { f.prRun.head_repository.id++; }],
    ["different PR", f => { f.prRun.referenced_workflows[0].ref = "refs/pull/8/merge"; }],
    ["wrong merge ref", f => { f.prRun.referenced_workflows[0].ref = "refs/heads/main"; }],
    ["other called workflow", f => { f.prRun.referenced_workflows[0].path = `${repo}/other.yml@${tested}`; }],
    ["missing native provenance", f => { f.prRun.referenced_workflows = []; }],
    ["skipped/draft job", f => { f.job.conclusion = "skipped"; }],
    ["cancelled run", f => { f.prRun.conclusion = "cancelled"; }],
    ["lookalike job", f => { f.job.name = "Test"; }],
    ["job tested the PR head instead of the merge", f => { f.job.name = `Verify / Test ${head}`; }],
  ])("requires fresh verification for %s", (_, mutate) => {
    const f = fixture();
    mutate(f);
    expect(findProof(f.input)).toBeUndefined();
  });

  it.each(["push", "workflow_dispatch"])("deploy reuses an exact main %s check, never a branch run", trigger => {
    const f = fixture();
    Object.assign(f.input, { event: "workflow_dispatch", sha: base });
    f.mainRun.event = trigger;
    expect(findProof(f.input)).toContain("run 2");
    f.mainRun.head_branch = "topic";
    expect(findProof(f.input)).toBeUndefined();
  });

  it("reuses an exact main verify job from a previous deployment, but never its own or another ref's", () => {
    const f = fixture();
    f.input.event = "workflow_dispatch";
    expect(findProof(f.input)).toBeUndefined();
    f.runs.push(f.deployRun);
    expect(findProof(f.input)).toContain("run 3");
    f.deployRun.status = "waiting";
    f.deployRun.conclusion = null;
    expect(findProof(f.input)).toContain("run 3");
    f.input.runId = 3;
    expect(findProof(f.input)).toBeUndefined();
    f.input.runId = 99;
    f.deployRun.referenced_workflows[0].ref = "refs/tags/main";
    expect(findProof(f.input)).toBeUndefined();
  });
});
