import { describe, expect, it } from "vitest";
import { browserScope, selectScope } from "../scripts/ci/browser-scope.mjs";

const modified = (...paths) => paths.map(path => `M\0${path}\0`).join("");

describe("browser coverage for the tested merge diff", () => {
  it("only narrows a PR with both expected merge parents, never a release or manual run", () => {
    const env = { GITHUB_EVENT_NAME: "pull_request", PR_BASE: "base", PR_HEAD: "head" };
    const git = command => command === "log" ? "base head\n" : modified("src/statistics-chart.js");
    expect(selectScope(env, git)).toBe("tests/browser/field-atlas.spec.js tests/browser/import-ui.spec.js");
    for (const change of [{ PR_BASE: "old" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "workflow_dispatch" }]) {
      expect(selectScope({ ...env, ...change }, git)).toBe("full");
    }
  });

  it("keeps overlapping import flows and an explicitly changed browser spec", () => {
    expect(browserScope(modified("README.md", "src/importer.js", "tests/browser/cache-startup.spec.js"))).toBe(
      ["cache-startup", "cloud-library", "import-ui", "settings-import"].map(name => `tests/browser/${name}.spec.js`).join(" "),
    );
    expect(browserScope(modified("infra/README.md"))).toBe("none");
  });

  it.each([
    modified("src/field-wreck-dives.js", "src/importer.js"),
    modified("src/importer.js", "sw.js"),
    modified("package-lock.json"), modified(".github/workflows/verify.yml"),
    modified("tests/browser/cloud-api.js"), modified("tests/browser/new.spec.js"),
    modified("src/new-feature.js"), modified("README.md\nsw.js"),
    "D\0src/importer.js\0A\0src/parser.js\0", "", "M\0README.md",
  ])("falls back to the full suite for broad, shared, unknown or incomplete input %j", diff => {
    expect(browserScope(diff)).toBe("full");
  });
});
