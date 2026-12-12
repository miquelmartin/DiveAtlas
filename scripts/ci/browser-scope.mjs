import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const specs = ["cache-startup", "cloud-library", "dive-facilities", "field-atlas", "import-ui", "settings-import", "shell-upgrade", "wreck-dives"];
const groups = [
  [/^(src\/(statistics-chart|profile-chart)\.js|tests\/statistics-chart\.test\.js)$/, ["import-ui"]],
  [/^(src\/(import-worker|importer|parser|country)\.js|tests\/(parser|importer)\.test\.js)$/, ["import-ui", "settings-import", "cloud-library"]],
  [/^(src\/field-wreck-dives\.js|chart\/wreck-dives\/.+|tests\/wreck-dives\.test\.js)$/, ["wreck-dives", "field-atlas", "shell-upgrade"]],
  [/^(src\/field-facilities\.js|chart\/dive-facilities\/.+)$/, ["dive-facilities", "field-atlas", "shell-upgrade"]],
  [/^(src\/field-(contours|contour-worker|depth-band|depth-layer)\.js|tests\/field-contours\.test\.js|chart\/undersea-landmarks\.json)$/, ["field-atlas", "shell-upgrade"]],
];

// Only known, isolated changes can narrow the suite. A deletion (including
// the old side of a rename) or crossing feature boundaries takes the full path.
export function browserScope(diff) {
  const fields = diff.split("\0");
  if (fields.pop() !== "" || !fields.length || fields.length % 2) return "full";
  const selected = new Set(), areas = new Set();
  for (let i = 0; i < fields.length; i += 2) {
    const [status, path] = fields.slice(i, i + 2);
    if (!["A", "M"].includes(status)) return "full";
    if (["README.md", "infra/README.md", "LICENSE"].includes(path)) continue;
    const spec = specs.find(name => path === `tests/browser/${name}.spec.js`);
    const group = groups.find(([pattern]) => pattern.test(path));
    if (!spec && !group) return "full";
    if (group) areas.add(group);
    for (const name of spec ? [spec] : group[1]) selected.add(name);
  }
  if (areas.size > 1 || selected.size === specs.length) return "full";
  return [...selected].sort().map(name => `tests/browser/${name}.spec.js`).join(" ") || "none";
}

export function selectScope(env, git) {
  if (env.GITHUB_EVENT_NAME !== "pull_request") return "full";
  if (git("log", "-1", "--format=%P").trim() !== `${env.PR_BASE} ${env.PR_HEAD}`) {
    console.warn("Unexpected merge parents; testing the full browser suite.");
    return "full";
  }
  return browserScope(git("diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(selectScope(process.env, (...args) => execFileSync("git", args, { encoding: "utf8" })));
  } catch (error) {
    console.warn(`Cannot determine merge diff; testing the full browser suite: ${error.message}`);
    console.log("full");
  }
}
