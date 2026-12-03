// Parses an SDD ledger (progress journal of subagent-driven development).
import { firstIssueId } from "./spec.mjs";

const DOC_PLAN = /docs\/superpowers\/plans\/[^\s`'")\]]+\.md/;

export function parseLedger(text) {
  const rawPlan = text.match(/^#[ \t]+SDD ledger[ \t]+[—–-][ \t]+plan:[ \t]*(\S+)/m)?.[1] ?? null;
  // Absolute or quoted paths are reduced to the repo-relative docs path the scan uses.
  const plan = rawPlan === null ? null : (rawPlan.match(DOC_PLAN)?.[0] ?? rawPlan.replace(/^`|`$/g, ""));
  const spec = text.match(/docs\/superpowers\/specs\/[^\s`'")]+\.md/)?.[0] ?? null;
  const linear = text.match(/Linear:\s*([^\n]*)/);
  const issue = linear ? firstIssueId(linear[1]) : null;
  const worktree = text.match(/Worktree:[ \t]*(.+?)[ \t]*$/m)?.[1] ?? null;
  const branch = text.match(/Branch:[ \t]*`?([^\s,`]+)/)?.[1] ?? null;

  // Collect every status mention with its position, then apply in textual order.
  const events = [];
  for (const m of text.matchAll(/Task (\d+): (dispatching|implemented|complete)\b/g)) {
    events.push({ at: m.index, n: Number(m[1]), state: m[2] });
  }
  for (const m of text.matchAll(/Task (\d+) review\b/g)) {
    events.push({ at: m.index, n: Number(m[1]), state: "review" });
  }
  for (const m of text.matchAll(/Task (\d+): fix round (\d+)\//g)) {
    events.push({ at: m.index, n: Number(m[1]), state: "review", round: Number(m[2]) });
  }
  events.sort((a, b) => a.at - b.at);

  const tasks = {};
  for (const e of events) {
    const prev = tasks[e.n];
    tasks[e.n] = { state: e.state, fix_round: Math.max(prev?.fix_round ?? 0, e.round ?? 0) };
  }
  return { plan, spec, issue, worktree, branch, tasks };
}
