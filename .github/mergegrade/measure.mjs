// MergeGrade measurement script, version 1. Run by .github/workflows/mergegrade.yml.
//
// Finds the test runner, measures coverage (vitest or jest) and runs `tsc --noEmit`, then
// writes the numbers to .mergegrade-result.json for the workflow's upload step. Only
// numbers and statuses go into that file: no code, no test names, no output.
// It always exits 0, so MergeGrade never fails your CI.
//
// The measuring logic takes a `system` object (files, commands, environment), so it can be
// tested without running anything; the bottom of the file wires in the real one.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const VERSION = "1";
const OUT = ".mergegrade-result.json";
const COVERAGE_DIR = ".mergegrade-coverage";
const COVERAGE_TIMEOUT_MS = 15 * 60 * 1000;
const TSC_TIMEOUT_MS = 5 * 60 * 1000;
const TEST_FILE = /(^|\/)__tests__\/.+\.(ts|tsx|js|jsx|mjs|cjs)$|\.(test|spec)\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SKIPPED_DIR = /(^|\/)(node_modules|dist|build|out|coverage|vendor)(\/|$)|(^|\/)\.[^/]+(\/|$)/;

/**
 * @typedef {{ status: number | null, stdout: string, error?: Error }} CommandResult
 * @typedef {object} System
 * @property {(file: string) => any} readJson parsed JSON, or null when missing or invalid
 * @property {(file: string) => boolean} exists
 * @property {(dir: string) => void} removeDir
 * @property {(command: string, args: string[], timeoutMs: number) => CommandResult} run
 * @property {() => string[] | null} trackedFiles the repository's files, or null without git
 * @property {Record<string, string | undefined>} env
 */

/** The same rules MergeGrade's analyzer uses: a unit runner wins over an e2e one. */
export function detectRunner(pkg) {
  const deps = Object.assign({}, pkg.dependencies, pkg.devDependencies);
  const script = String((pkg.scripts && pkg.scripts.test) || "");
  const uses = (name, inScript) => name in deps || inScript.test(script);
  if (uses("vitest", /\bvitest\b/)) return "vitest";
  if (uses("jest", /\bjest\b/)) return "jest";
  if (/node\s+(--[\w-]+\s+)*--test\b/.test(script)) return "node:test";
  if (/\bbun\s+test\b/.test(script)) return "bun";
  if (uses("mocha", /\bmocha\b/)) return "mocha";
  if (uses("@playwright/test", /\bplaywright\b/) || uses("cypress", /\bcypress\b/)) return "e2e";
  return null;
}

/** @param {string[] | null} files */
export const countTestFiles = (files) => (files === null ? null : files.filter((f) => TEST_FILE.test(f) && !SKIPPED_DIR.test(f)).length);

/**
 * Coverage from the json-summary report. A run that covered nothing reports "Unknown"
 * instead of a number; a run that died (timeout, missing binary) is "failed".
 * @param {any} summary
 * @param {CommandResult} result
 */
export function coverageFromSummary(summary, result) {
  const total = summary && summary.total;
  if (!total || typeof total.lines?.pct !== "number") return { status: result.error || result.status === null ? "failed" : "no_report" };
  return { status: "ok", lines: total.lines.pct, branches: typeof total.branches?.pct === "number" ? total.branches.pct : null };
}

/** @param {CommandResult} result */
export function typecheckFromResult(result) {
  if (result.error || result.status === null) return { status: "error", errors: null };
  if (result.status === 0) return { status: "passed", errors: 0 };
  const errors = (String(result.stdout).match(/error TS\d+/g) || []).length;
  return errors ? { status: "failed", errors } : { status: "error", errors: null };
}

/**
 * vitest measures coverage through a provider package; without one, add the provider that
 * matches the installed vitest, for this run only.
 * @param {System} sys
 */
function ensureVitestCoverage(sys) {
  if (sys.exists("node_modules/@vitest/coverage-v8") || sys.exists("node_modules/@vitest/coverage-istanbul")) return;
  const vitest = sys.readJson("node_modules/vitest/package.json");
  if (!vitest || !vitest.version) return;
  const spec = "@vitest/coverage-v8@" + vitest.version;
  if (sys.exists("pnpm-lock.yaml")) sys.run("pnpm", ["add", "-D", ...(sys.exists("pnpm-workspace.yaml") ? ["-w"] : []), spec], COVERAGE_TIMEOUT_MS);
  else if (sys.exists("yarn.lock")) sys.run("yarn", ["add", "-D", spec], COVERAGE_TIMEOUT_MS);
  else sys.run("npm", ["install", "--no-save", "--no-audit", "--no-fund", spec], COVERAGE_TIMEOUT_MS);
}

/** @param {System} sys @param {"vitest" | "jest"} runner */
function coverageCommand(sys, runner) {
  if (runner === "jest") return ["--no-install", "jest", "--ci", "--coverage", "--coverageReporters=json-summary", "--coverageDirectory=" + COVERAGE_DIR];
  ensureVitestCoverage(sys);
  const options = ["enabled=true", "reporter=json-summary", "reportsDirectory=" + COVERAGE_DIR, "reportOnFailure=true"];
  return ["--no-install", "vitest", "run", ...options.map((o) => "--coverage." + o)];
}

/** @param {System} sys @param {string | null} runner @param {number | null} testFiles */
export function measureCoverage(sys, runner, testFiles) {
  if (testFiles === 0) return { coverage: { status: "no_tests" }, testsPassed: null };
  if (!runner) return { coverage: { status: "no_runner" }, testsPassed: null };
  if (runner !== "vitest" && runner !== "jest") return { coverage: { status: "unsupported_runner" }, testsPassed: null };
  sys.removeDir(COVERAGE_DIR);
  const result = sys.run("npx", coverageCommand(sys, runner), COVERAGE_TIMEOUT_MS);
  return { coverage: coverageFromSummary(sys.readJson(COVERAGE_DIR + "/coverage-summary.json"), result), testsPassed: result.status === 0 };
}

/** tsc from the project's own TypeScript when installed, else TypeScript 5 from npm. */
export function typecheck(sys) {
  const config = sys.exists("tsconfig.json") ? "tsconfig.json" : sys.exists("jsconfig.json") ? "jsconfig.json" : null;
  if (!config) return { status: "no_config", errors: null };
  const local = "node_modules/typescript/bin/tsc";
  const result = sys.exists(local)
    ? sys.run("node", [local, "--noEmit", "-p", config], TSC_TIMEOUT_MS)
    : sys.run("npx", ["-y", "-p", "typescript@5", "tsc", "--noEmit", "-p", config], TSC_TIMEOUT_MS);
  return typecheckFromResult(result);
}

/** The result the upload step sends. @param {System} sys */
export function measure(sys) {
  const runner = detectRunner(sys.readJson("package.json") || {});
  const testFiles = countTestFiles(sys.trackedFiles());
  const pr = Number(sys.env.PR_NUMBER);
  return {
    version: VERSION,
    sha: sys.env.HEAD_SHA || undefined,
    pr: Number.isInteger(pr) && pr > 0 ? pr : null,
    install: sys.env.INSTALL_OUTCOME || null,
    runner,
    testFiles,
    ...measureCoverage(sys, runner, testFiles),
    typecheck: typecheck(sys),
  };
}

/** @type {System} */
const realSystem = {
  readJson(file) {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return null; // missing or not JSON: callers treat both as absent
    }
  },
  exists: existsSync,
  removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
  run(command, args, timeout) {
    // Output goes to the workflow log; only the exit status and tsc's error count are kept.
    console.log("$ " + [command, ...args].join(" "));
    const result = spawnSync(command, args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    process.stdout.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
    return { status: result.status, stdout: result.stdout || "", error: result.error };
  },
  trackedFiles() {
    const result = spawnSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    return result.status === 0 ? result.stdout.split("\n") : null;
  },
  env: process.env,
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = measure(realSystem);
    writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
    console.log("MergeGrade result: " + JSON.stringify(result));
  } catch (err) {
    // Never fail the user's CI: report and leave no result, so nothing is uploaded.
    console.log("::warning::MergeGrade could not measure this commit: " + (err instanceof Error ? err.message : String(err)));
  }
}
