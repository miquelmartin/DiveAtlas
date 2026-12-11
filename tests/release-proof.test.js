import { describe, expect, it } from "vitest";
import { findProof } from "../scripts/ci/release-proof.mjs";

const [release, base, head, tested, tree] = "abcde".split("").map(c => c.repeat(40));
const repo = "owner/DiveAtlas", repoId = 12;

function fixture() {
  const pr = { number: 7, merged_at: "today", merge_commit_sha: release, base: { ref: "main", repo: { id: repoId } },
    head: { sha: head, repo: { id: repoId } } };
  const job = { name: `Verify / Test ${tested}`, status: "completed", conclusion: "success", run_attempt: 2,
    started_at: "2026-01-01T10:00:00Z", completed_at: "2026-01-01T10:04:00Z" };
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
  const jobs = { 1: [job], 2: [{ ...job, name: `Verify / Test ${base}` }], 3: [{ ...job, name: `Verify / Test ${release}` }] };
  const state = { runs: [prRun, mainRun], pr, prRun, mainRun, deployRun, commit, job, jobs, changedPolicy: "" };
  function addMain(id, trigger, conclusion, hour) {
    const r = run(id, trigger, release, release, "refs/heads/main");
    r.conclusion = conclusion;
    r.updated_at = `2026-01-01T${hour}:04:00Z`;
    state.runs.push(r);
    jobs[id] = [{ ...jobs[3][0], conclusion, started_at: `2026-01-01T${hour}:00:00Z`, completed_at: `2026-01-01T${hour}:04:00Z` }];
  }
  const input = {
    repo, repoId, sha: release, runId: 99, attempt: 2, event: "push", before: base, forced: "false",
    git: (...args) => {
      if (args[0] === "diff") return state.changedPolicy;
      return { "HEAD^1": base, "HEAD^{tree}": tree }[args[1]];
    },
    api: path => {
      const { pathname, searchParams } = new URL(path, "https://example.test/");
      if (pathname === `/commits/${release}/pulls`) return [pr];
      if (pathname === `/commits/${base}/pulls`) return [];
      if (pathname === `/git/commits/${tested}`) return commit;
      const match = pathname.match(/^\/actions\/runs\/(\d+)\/jobs$/);
      if (match && searchParams.get("filter") === "all") return { jobs: jobs[match[1]] };
      if (pathname.startsWith("/actions/workflows/")) return {
        workflow_runs: state.runs.filter(r => pathname === `/actions/workflows/${r.path.split("/").pop()}/runs` &&
          r.event === searchParams.get("event") && r.head_sha === searchParams.get("head_sha")),
      };
      throw new Error(`Unexpected request: ${path}`);
    },
  };
  return { ...state, state, input, addMain };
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

  it("blocks a green PR and older main checks after main fails; only a later explicit full main check clears it", () => {
    const f = fixture();
    f.addMain(4, "workflow_dispatch", "success", 11);
    f.addMain(5, "push", "failure", 12);
    f.addMain(6, "push", "success", 13);
    for (const event of ["push", "workflow_dispatch"]) {
      expect(() => findProof({ ...f.input, event })).toThrow("Verification failed in run 5");
    }
    expect(() => findProof({ ...f.input, beforeUpload: true })).toThrow("Verification failed in run 5");
    f.addMain(7, "workflow_dispatch", "success", 14);
    expect(findProof(f.input)).toContain("run 7");
  });

  it("honors failed attempts on the exact PR merge tree even when main once passed", () => {
    const f = fixture();
    f.addMain(4, "workflow_dispatch", "success", 11);
    f.jobs[1].push({ ...f.job, run_attempt: 3, completed_at: "2026-01-01T12:04:00Z", conclusion: "failure" });
    expect(() => findProof(f.input)).toThrow("Verification failed in run 1");
    f.commit.tree.sha = head;
    expect(findProof(f.input)).toContain("main verification");
  });

  it("re-running deploy cannot hide a prior failed attempt of the same run", () => {
    const f = fixture();
    f.runs.push(f.deployRun);
    Object.assign(f.input, { runId: 3, attempt: 3, event: "workflow_dispatch" });
    f.jobs[3][0].conclusion = "timed_out";
    expect(() => findProof(f.input)).toThrow("Verification failed in run 3");
  });

  it("does not turn a trusted failed Verify run into an automatic retry if job details are unavailable", () => {
    const f = fixture();
    f.addMain(4, "push", "failure", 12);
    const api = f.input.api;
    f.input.api = path => {
      if (path.startsWith("actions/runs/4/jobs?")) throw new Error("unavailable");
      return api(path);
    };
    expect(() => findProof(f.input)).toThrow("Verification failed in run 4");
  });

  it("uses a legacy exact-main push failure only as a veto, never a legacy green as proof", () => {
    const f = fixture();
    f.input.event = "workflow_dispatch";
    f.addMain(4, "push", "failure", 12);
    const legacy = f.runs.at(-1);
    legacy.referenced_workflows = [];
    expect(() => findProof(f.input)).toThrow("Verification failed in run 4");
    legacy.conclusion = "success";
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
    f.deployRun.status = "completed";
    f.deployRun.conclusion = "failure"; // The subsequent deployment failed, not the test job.
    expect(findProof(f.input)).toContain("run 3");
    f.input.runId = 3;
    expect(findProof(f.input)).toBeUndefined();
    f.input.runId = 99;
    f.deployRun.referenced_workflows[0].ref = "refs/tags/main";
    expect(findProof(f.input)).toBeUndefined();
  });
});
