// Build the side panel's view of one plan from the plan file, its ledger
// snapshot and the pull requests attached to it. Pure: no I/O.

function latestMergedAt(prs) {
  let latest = null;
  for (const p of prs) {
    if (p.state === "merged" && p.merged_at && (!latest || p.merged_at > latest)) latest = p.merged_at;
  }
  return latest;
}

function deriveState(tasks, source, prs, laterHasData, listed) {
  // PRs closed without merging take no part in the state.
  const counted = prs.filter((p) => p.state !== "closed");
  if (counted.some((p) => p.state === "open")) return "pr_open";
  if (counted.length > 0 && counted.every((p) => p.state === "merged")) return "merged";
  // The ledger is deleted and the plan's commits are in the base ref: merged without a pull request.
  if (source?.gone_at && source.merged_at) return "merged";
  // A deleted ledger means the plan finished, even if its task list did not parse.
  // With no task list in the plan file, a live ledger cannot show that every task is done.
  if (source?.gone_at || (listed > 0 && tasks.every((t) => t.state === "complete"))) return "tasks_done";
  if (source && Object.keys(source.tasks ?? {}).length > 0) return "running";
  if (laterHasData) return "unknown";
  return "not_started";
}

// `laterHasData` true turns a plan with no snapshot and no PR into `unknown` rather than `not_started`.
// The caller sets it when a later plan of the work has data, and also when the plan is on the base ref
// with no snapshot, no PR and no strongly linked session (it most likely shipped without a trace).
export function planView(plan, source, prs, laterHasData) {
  const gone = Boolean(source?.gone_at);
  const known = new Set(plan.tasks.map((t) => t.n));
  // Snapshot tasks the plan file does not list (renumbered or added later) still count.
  const extra = Object.keys(source?.tasks ?? {}).map(Number).filter((n) => Number.isFinite(n) && !known.has(n))
    .sort((a, b) => a - b).map((n) => ({ n, title: "" }));
  const tasks = [...plan.tasks, ...extra].map(({ n, title }) => {
    const t = source?.tasks?.[n];
    // A deleted ledger means Superpowers finished the plan: every task is complete.
    return { n, title, state: gone ? "complete" : (t?.state ?? "pending"), fix_round: t?.fix_round ?? 0 };
  });
  const state = deriveState(tasks, source, prs, laterHasData, plan.tasks.length);
  // Merged with no ledger ever seen: the work shipped, so every task counts as complete.
  if (state === "merged" && !source) {
    for (const t of tasks) Object.assign(t, { state: "complete", fix_round: 0 });
  }
  const total = tasks.length;
  const done = state === "unknown" ? 0 : tasks.filter((t) => t.state === "complete").length;

  let finished_at = null;
  if (state === "merged") finished_at = latestMergedAt(prs) ?? source?.merged_at ?? null;
  else if (state === "tasks_done" && gone) finished_at = source.gone_at;

  return {
    path: plan.rel,
    title: plan.title,
    tasks,
    done,
    total,
    // A gone ledger's worktree may have been removed with it: then the folder the scan found the
    // plan file in is the one that exists.
    worktree: (gone ? plan.worktree ?? source.worktree : source?.worktree ?? plan.worktree) ?? null,
    branch: source?.branch ?? null,
    prs,
    state,
    started_at: source ? (source.first_seen_at ?? source.seen_at ?? null) : null,
    finished_at,
  };
}
