import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const isSha = value => /^[0-9a-f]{40}$/.test(value);
const workflow = file => `.github/workflows/${file}.yml`;

// Use only GitHub-issued run, reusable-workflow and job metadata. No status
// contexts, PR-supplied digests, artifacts or PR branch checkouts.
export function findProof({ api, git, repo, repoId, runId, sha, event, before, forced }) {
  if (!isSha(sha) || git("rev-parse", "HEAD") !== sha) return;

  function candidates(file, trigger, head, ref) {
    const filter = trigger === "pull_request" ? "&status=success" : "&branch=main";
    const { workflow_runs } = api(`actions/workflows/${file}.yml/runs?event=${trigger}&head_sha=${head}${filter}&per_page=10`);
    return workflow_runs.flatMap(run => {
      if (run.id === runId || run.repository?.id !== repoId || run.head_repository?.id !== repoId ||
          run.path !== workflow(file) || run.event !== trigger || run.head_sha !== head ||
          (trigger !== "pull_request" && run.head_branch !== "main") ||
          (run.status === "completed" ? run.conclusion !== "success" : trigger === "pull_request")) return [];
      // For a relative workflow_call, GitHub records the caller's commit;
      // for PRs this is the synthetic merge SHA, NOT workflow_run.head_sha.
      const called = run.referenced_workflows?.find(w => w.ref === ref && isSha(w.sha) &&
        w.path === `${repo}/${workflow("check")}@${w.sha}`);
      return called ? [{ run, tested: called.sha }] : [];
    });
  }

  function passed({ run, tested }) {
    const { jobs } = api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    return jobs.some(job => job.name === `Verify / Test ${tested}` && job.status === "completed" && job.conclusion === "success");
  }

  function mainProof(commit) {
    for (const [file, trigger] of [["verify", "push"], ["verify", "workflow_dispatch"], ["deploy", "workflow_dispatch"]]) {
      for (const candidate of candidates(file, trigger, commit, "refs/heads/main")) {
        if (candidate.tested === commit && passed(candidate)) return candidate.run.id;
      }
    }
  }

  const known = mainProof(sha);
  if (known) return `main verification in run ${known}`;
  if (event !== "push" || forced !== "false" || !isSha(before) || git("rev-parse", "HEAD^1") !== before) return;

  // Bootstrap (and changes to the verifier itself) must run on trusted main.
  if (git("diff", "--name-only", before, sha, "--", ".github/workflows", "scripts/ci", "package.json",
    "package-lock.json", "scripts/static-check.mjs", "playwright.config.js", "vitest.config.js")) return;
  const pulls = api(`commits/${sha}/pulls?per_page=100`);
  const pr = pulls.find(p => p.merged_at && p.merge_commit_sha === sha && p.base.ref === "main" &&
    p.base.repo?.id === repoId && p.head.repo?.id === repoId && isSha(p.head.sha));
  if (!pr || !mainProof(before)) return;
  const tree = git("rev-parse", "HEAD^{tree}");
  for (const candidate of candidates("verify", "pull_request", pr.head.sha, `refs/pull/${pr.number}/merge`)) {
    const commit = api(`git/commits/${candidate.tested}`);
    if (commit.sha === candidate.tested && commit.tree?.sha === tree && commit.parents?.length === 2 &&
        commit.parents[0].sha === before && commit.parents[1].sha === pr.head.sha && passed(candidate)) {
      return `PR #${pr.number} merge tree ${tree} in run ${candidate.run.id}`;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const exec = (command, args) => execFileSync(command, args, { encoding: "utf8", timeout: 20_000 }).trim();
  let proof;
  try {
    proof = findProof({
      repo: env.GITHUB_REPOSITORY, repoId: Number(env.GITHUB_REPOSITORY_ID), runId: Number(env.GITHUB_RUN_ID),
      sha: env.GITHUB_SHA, event: env.GITHUB_EVENT_NAME, before: env.PUSH_BEFORE, forced: env.FORCED_PUSH,
      git: (...args) => exec("git", args),
      api: path => JSON.parse(exec("gh", ["api", `repos/${env.GITHUB_REPOSITORY}/${path}`])),
    });
  } catch (error) {
    console.warn(`Verification lookup unavailable: ${error.message}`);
  }
  console.log(proof ? `Reusing ${proof}` : "No matching trusted verification; running the full release checks.");
  appendFileSync(env.GITHUB_OUTPUT, `reuse=${Boolean(proof)}\n`);
}
