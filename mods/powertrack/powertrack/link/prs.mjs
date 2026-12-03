// Attach pull requests to plans. Pure: no I/O.
//
// For each PR, the first rule that names a known plan wins:
//   1. "hook":   a `gh pr create` event recorded the plan the session was running;
//   2. "body":   the PR description links the plan's path;
//   3. "branch": the PR head equals the plan's branch.
// When several plans qualify under one rule, the plan with the largest rel wins.
// Every PR goes to at most one plan; PRs that match none are returned in `rest`.

function largest(rels) {
  return rels.length ? rels.reduce((a, b) => (b > a ? b : a)) : null;
}

function toLink(pr, source) {
  return { number: pr.number, title: pr.title, state: pr.state, url: pr.url, source, merged_at: pr.merged_at ?? null };
}

export function assignPrs(plans, prs, prEvents) {
  const known = new Set(plans.map((p) => p.rel));

  const hookPlan = new Map(); // PR number -> plan rel; the latest event naming a known plan wins
  for (const ev of prEvents) {
    if (ev.plan && known.has(ev.plan)) hookPlan.set(ev.number, ev.plan);
  }

  const byPlan = new Map();
  const rest = [];
  for (const pr of prs) {
    let rel = hookPlan.get(pr.number) ?? null;
    let source = "hook";
    if (!rel) {
      rel = largest((pr.paths ?? []).filter((p) => known.has(p)));
      source = "body";
    }
    if (!rel) {
      rel = largest(plans.filter((p) => p.branch && p.branch === pr.head).map((p) => p.rel));
      source = "branch";
    }
    if (!rel) {
      rest.push(pr);
      continue;
    }
    if (!byPlan.has(rel)) byPlan.set(rel, []);
    byPlan.get(rel).push(toLink(pr, source));
  }
  return { byPlan, rest };
}
