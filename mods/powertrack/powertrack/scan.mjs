// Scans a repository and its worktrees for Superpowers specs, plans and SDD ledgers.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { runGit, listWorktrees, baseRef } from "./git.mjs";
import { parseLedger } from "./parse/ledger.mjs";
import { parseSpec } from "./parse/spec.mjs";
import { parsePlan } from "./parse/plan.mjs";

const SPECS = "docs/superpowers/specs";
const PLANS = "docs/superpowers/plans";
const DOCS_RE = /^docs\/superpowers\/(specs|plans)\/[^/]+\.md$/;

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function mtimeIso(path) {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return null;
  }
}

function lines(out) {
  return (out ?? "").split("\n").filter(Boolean);
}

// rel -> ISO date of the commit that added it, for files added to the default branch within the window.
function mainAdditions(main, base, sinceIso) {
  const out = runGit(main.path, [
    "log", base, "--diff-filter=A", "--name-only", "--format=%cI", "--", SPECS, PLANS,
  ]);
  const found = new Map();
  let date = null;
  for (const line of lines(out)) {
    if (/^\d{4}-\d\d-\d\dT/.test(line)) date = line;
    // The date filter is applied here: git's own --since stops at the first old commit it meets,
    // which drops newer commits behind it when committer dates are not monotonic.
    else if (DOCS_RE.test(line) && !found.has(line) && Date.parse(date) >= Date.parse(sinceIso)) {
      found.set(line, date);
    }
  }
  return found;
}

// rel -> added date (null when the file is not committed) for docs that exist only on a worktree's branch.
function worktreeAdditions(tree, base, baseCommit) {
  // Applies to every worktree, the main one included (it may sit on a feature branch, or be a local
  // default branch that is ahead of origin). A tree whose HEAD is the base commit has no branch docs.
  const found = new Map();
  const head = runGit(tree.path, ["rev-parse", "HEAD"])?.trim() ?? null;
  const diff = head !== null && head === baseCommit ? "" : runGit(tree.path, ["diff", "--name-only", `${base}...HEAD`, "--", "docs/superpowers"]);
  for (const rel of lines(diff)) {
    if (!DOCS_RE.test(rel) || !readText(join(tree.path, rel))) continue;
    const date = runGit(tree.path, ["log", "--diff-filter=A", "--format=%cI", "-1", "--", rel])?.trim();
    found.set(rel, date || null);
  }
  const status = runGit(tree.path, ["status", "--porcelain", "-uall", "--", "docs/superpowers"]);
  for (const line of lines(status)) {
    const rel = line.slice(3).replace(/^"|"$/g, "");
    if (!DOCS_RE.test(rel) || found.has(rel) || !readText(join(tree.path, rel))) continue;
    found.set(rel, null);
  }
  return found;
}

function ledgersIn(tree) {
  const root = join(tree.path, ".superpowers/sdd");
  let head; // the commit the tree is at, asked once and only when the tree has a ledger
  let dirs;
  try {
    dirs = readdirSync(root);
  } catch {
    return [];
  }
  const result = [];
  for (const dir of dirs) {
    const file = join(root, dir, "progress.md");
    const text = readText(file);
    if (text === null) continue;
    const l = parseLedger(text);
    head ??= runGit(tree.path, ["rev-parse", "HEAD"])?.trim() || null;
    // The ledger's own "Worktree:" text is free prose; the folder it was found in is the truth.
    result.push({
      plan: l.plan, spec: l.spec, issue: l.issue,
      worktree: tree.path, branch: l.branch, head, tasks: l.tasks,
      mtime: mtimeIso(file),
    });
  }
  return result;
}

export function scanRepo(repo, { days = 30, now = new Date() } = {}) {
  const trees = listWorktrees(repo);
  const main = trees[0] ?? { path: repo, branch: null };
  const sinceIso = new Date(new Date(now).getTime() - days * 86400000).toISOString();

  // rel -> { tree, added, text }; worktree versions replace main's only when the content differs.
  const docs = new Map();
  const add = (tree, rel, added, content) => {
    const text = content ?? readText(join(tree.path, rel));
    if (text === null) return;
    const prev = docs.get(rel);
    if (prev && prev.text === text) return;
    docs.set(rel, { tree, added: added ?? mtimeIso(join(tree.path, rel)), text });
  };

  const base = baseRef(repo);
  const baseCommit = runGit(main.path, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`])?.trim() ?? null;
  // Read from the base ref itself: the main tree may have another branch checked out, or be behind origin.
  for (const [rel, date] of mainAdditions(main, base, sinceIso)) {
    const blob = runGit(main.path, ["show", `${base}:${rel}`]);
    if (blob !== null) add(main, rel, date, blob);
  }
  for (const tree of trees) {
    for (const [rel, date] of worktreeAdditions(tree, base, baseCommit)) add(tree, rel, date);
  }
  // Docs present on the base ref (possibly edited in a worktree since).
  const onBase = new Set(lines(baseCommit ? runGit(main.path, ["ls-tree", "-r", "--name-only", base, "--", SPECS, PLANS]) : ""));

  const specs = [];
  const plans = [];
  for (const [rel, d] of [...docs].sort(([a], [b]) => a.localeCompare(b))) {
    if (rel.startsWith(SPECS + "/")) {
      const { title, issue, plans_total, plan_titles } = parseSpec(d.text);
      specs.push({ rel, title, issue, plans_total, plan_titles, worktree: d.tree.path, added_at: d.added, on_default: onBase.has(rel) });
    } else {
      const { title, spec, issue, tasks } = parsePlan(d.text);
      plans.push({ rel, title, spec, issue, tasks, worktree: d.tree.path, added_at: d.added, on_default: onBase.has(rel) });
    }
  }

  const ledgers = trees.flatMap(ledgersIn);
  // Whether a commit is in the base ref: how a plan merged without a pull request is told.
  const in_base = (commit) => Boolean(commit && baseCommit)
    && runGit(main.path, ["merge-base", "--is-ancestor", commit, baseCommit]) !== null;
  return { repo, name: basename(repo), specs, plans, ledgers, worktrees: trees, in_base };
}
