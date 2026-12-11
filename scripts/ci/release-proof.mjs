import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const isSha = value => /^[0-9a-f]{40}$/.test(value);
const workflow = file => `.github/workflows/${file}.yml`;
const isFailure = outcome => outcome === "failure" || outcome === "timed_out";
class FailedVerification extends Error {}

function outstandingFailure(history) {
  const recovery = Math.max(-Infinity, ...history.filter(r => r.full && !r.failed).map(r => r.start));
  return history.find(r => r.failed && !(recovery > r.end));
}

// Use only GitHub-issued run, reusable-workflow and job metadata. No status
// contexts, PR-supplied digests, artifacts or PR branch checkouts.
export function findProof({ api, git, repo, repoId, runId, attempt, sha, event, before, forced, beforeUpload = false }) {
  if (!isSha(sha)) throw new Error("Missing or invalid release SHA");

  function* pages(path, key) {
    for (let page = 1; page <= 10; page++) {
      const result = api(`${path}&per_page=100&page=${page}`);
      yield* result[key];
      if (result[key].length < 100 || page * 100 >= result.total_count) return;
    }
    throw new Error("Actions history exceeds the lookup limit");
  }

  function* receipts(file, trigger, head, ref, matches) {
    const filter = trigger === "pull_request" ? "" : "&branch=main";
    for (const run of pages(`actions/workflows/${file}.yml/runs?event=${trigger}&head_sha=${head}${filter}`, "workflow_runs")) {
      if (run.repository?.id !== repoId || run.head_repository?.id !== repoId ||
          run.path !== workflow(file) || run.event !== trigger || run.head_sha !== head ||
          (trigger !== "pull_request" && run.head_branch !== "main")) continue;
      const redVerify = file === "verify" && run.status === "completed" && isFailure(run.conclusion);
      // A failed exact-SHA main push of Verify can veto release even if it
      // predates workflow_call (or failed before a reusable job was created).
      // Never use this weaker evidence to grant a pass.
      if (redVerify && trigger === "push") yield { id: run.id, failed: true, end: Date.parse(run.updated_at) };
      // For a relative workflow_call, GitHub records the caller's commit;
      // for PRs this is the synthetic merge SHA, NOT workflow_run.head_sha.
      const called = run.referenced_workflows?.find(w => w.ref === ref && isSha(w.sha) &&
        w.path === `${repo}/${workflow("check")}@${w.sha}`);
      if (!called || !matches(called.sha)) continue;
      // Verify has only one job; a failed deployment, in contrast, need not
      // mean verification failed. Preserve a known red even if jobs are unavailable.
      if (redVerify && trigger !== "push") {
        yield { id: run.id, failed: true, end: Date.parse(run.updated_at) };
      }
      for (const job of pages(`actions/runs/${run.id}/jobs?filter=all`, "jobs")) {
        if (job.name !== `Verify / Test ${called.sha}` || job.status !== "completed" ||
            (run.id === runId && job.run_attempt === attempt)) continue;
        const failed = isFailure(job.conclusion);
        if (!failed && (job.conclusion !== "success" ||
            (file !== "deploy" && run.status === "completed" && run.conclusion !== "success"))) continue;
        yield { id: run.id, failed, start: Date.parse(job.started_at), end: Date.parse(job.completed_at),
          full: file === "verify" && trigger === "workflow_dispatch" };
      }
    }
  }

  function* mainHistory(commit) {
    for (const [file, trigger] of [["verify", "workflow_dispatch"], ["verify", "push"], ["deploy", "workflow_dispatch"]]) {
      yield* receipts(file, trigger, commit, "refs/heads/main", tested => tested === commit);
    }
  }

  const history = [];
  try {
    for (const r of mainHistory(sha)) history.push(r);
    const main = history.filter(r => !r.failed).sort((a, b) => b.end - a.end)[0];
    const known = main && `main verification in run ${main.id}`;
    // The deploy job already needs a successful exact-SHA check. Don't let
    // a main verification that turned red during production approval slip by.
    if (beforeUpload) return;
    if (outstandingFailure(history)) return; // the finally block stops this release
    const parent = git("rev-parse", "HEAD^1");
    // Bootstrap (and changes to the verifier itself) must run on trusted main.
    if (git("diff", "--name-only", parent, sha, "--", ".github/workflows", "scripts/ci", "package.json",
      "package-lock.json", "scripts/static-check.mjs", "playwright.config.js", "vitest.config.js")) return known;
    const pulls = api(`commits/${sha}/pulls?per_page=100`);
    const pr = pulls.find(p => p.merged_at && p.merge_commit_sha === sha && p.base.ref === "main" &&
      p.base.repo?.id === repoId && p.head.repo?.id === repoId && isSha(p.head.sha));
    if (!pr) return known;
    const tree = git("rev-parse", "HEAD^{tree}");
    const matches = tested => {
      const commit = api(`git/commits/${tested}`);
      return commit.sha === tested && commit.tree?.sha === tree && commit.parents?.length === 2 &&
        commit.parents[0].sha === parent && commit.parents[1].sha === pr.head.sha;
    };
    for (const r of receipts("verify", "pull_request", pr.head.sha, `refs/pull/${pr.number}/merge`, matches)) history.push(r);
    if (known || event !== "push" || forced !== "false" || before !== parent) return known;
    const passed = history.find(r => !r.failed);
    if (passed) {
      const baseline = [...mainHistory(parent)];
      if (baseline.some(r => !r.failed) && !outstandingFailure(baseline)) {
        return `PR #${pr.number} merge tree ${tree} in run ${passed.id}`;
      }
    }
  } finally {
    // Even a later API error must not turn an already observed red check into
    // an automatic retry. Only a deliberate, newer full main check clears it.
    const red = outstandingFailure(history);
    if (red) {
      throw new FailedVerification(`Verification failed in run ${red.id}. Investigate, then dispatch Verify DiveAtlas on main to re-verify these contents.`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const beforeUpload = process.argv[2] === "--before-upload";
  const exec = (command, args) => execFileSync(command, args, { encoding: "utf8", timeout: 20_000 }).trim();
  let proof;
  try {
    proof = findProof({
      repo: env.GITHUB_REPOSITORY, repoId: Number(env.GITHUB_REPOSITORY_ID), runId: Number(env.GITHUB_RUN_ID),
      sha: env.GITHUB_SHA, attempt: Number(env.GITHUB_RUN_ATTEMPT), event: env.GITHUB_EVENT_NAME,
      before: env.PUSH_BEFORE, forced: env.FORCED_PUSH, beforeUpload,
      git: (...args) => exec("git", args),
      api: path => JSON.parse(exec("gh", ["api", `repos/${env.GITHUB_REPOSITORY}/${path}`])),
    });
  } catch (error) {
    if (beforeUpload || error instanceof FailedVerification) throw error;
    console.warn(`Verification lookup unavailable: ${error.message}`);
  }
  if (beforeUpload) {
    console.log("No superseding main verification failure before upload.");
  } else {
    console.log(proof ? `Reusing ${proof}` : "No matching trusted verification; running the full release checks.");
    appendFileSync(env.GITHUB_OUTPUT, `reuse=${Boolean(proof)}\n`);
  }
}
