// Thin git helpers. Every failure degrades to null or an empty result.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname } from "node:path";

export function runGit(cwd, args) {
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10000,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

// Path of the main working tree of the repository that contains `cwd`.
export function mainRepo(cwd) {
  if (!cwd || !existsSync(cwd)) return null;
  const out = runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!out) return null;
  const common = out.trim();
  if (!common) return null;
  try {
    const real = realpathSync(common);
    // A normal repo has <repo>/.git; a bare repo has no main working tree.
    return basename(real) === ".git" ? dirname(real) : null;
  } catch {
    return null;
  }
}

function realOr(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// Worktrees of the repository, the main one first.
export function listWorktrees(repo) {
  const out = runGit(repo, ["worktree", "list", "--porcelain"]);
  if (!out) return [];
  const list = [];
  for (const block of out.split(/\n\n+/)) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path || /^bare$/m.test(block)) continue;
    const ref = block.match(/^branch (.+)$/m)?.[1] ?? null;
    list.push({ path: realOr(path), branch: ref ? ref.replace(/^refs\/heads\//, "") : null });
  }
  return list;
}

const resolves = (repo, ref) => runGit(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) !== null;

// Name of the default branch: from origin/HEAD when set, else main, else master (the first whose
// remote-tracking or local ref resolves), else "main".
export function defaultBranch(repo) {
  const head = runGit(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])?.trim();
  if (head) return head.replace(/^origin\//, "");
  for (const name of ["main", "master"]) {
    if (resolves(repo, `refs/remotes/origin/${name}`) || resolves(repo, `refs/heads/${name}`)) return name;
  }
  return "main";
}

// The ref docs are compared against: origin/<default> when that remote-tracking ref resolves, else
// the local branch. Nothing is fetched: a local branch far behind origin would hide recent docs.
export function baseRef(repo) {
  const name = defaultBranch(repo);
  return resolves(repo, `refs/remotes/origin/${name}`) ? `origin/${name}` : name;
}
