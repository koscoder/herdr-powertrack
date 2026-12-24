// Parses an SDD ledger (progress journal of subagent-driven development).
import { firstIssueId } from "./spec.mjs";
import { DEFAULT_DIRS, findDocRef } from "../dirs.mjs";

// Where a record starts: a line (a bullet allowed) or a sentence. `Task 8:`, `Tasks 1-16:`,
// the older `Task 8 review …`, or the short form `T8 …` / `T8: …`.
const HEAD = /(?:^[ \t]*(?:[-*][ \t]+)?|[.;][ \t]+)(?:Tasks? (\d+)(?:[ \t]*[-–][ \t]*(\d+))?(?::|[ \t]+(?=review\b))|T(\d+)(?::|[ \t]+))[ \t]*/g;

export function parseLedger(text, dirs = DEFAULT_DIRS) {
  const rawPlan = text.match(/^#[ \t]+(?:SDD|PDD) ledger[ \t]+[—–-][ \t]+plan:[ \t]*(\S+)/m)?.[1] ?? null;
  // Absolute or quoted paths are reduced to the repo-relative docs path the scan uses.
  const plan = rawPlan === null || rawPlan === "-" ? null : (findDocRef(rawPlan, dirs, "plan") ?? rawPlan.replace(/^`|`$/g, ""));
  const spec = findDocRef(text, dirs, "spec");
  const linear = text.match(/Linear:\s*([^\n]*)/);
  const issue = linear ? firstIssueId(linear[1]) : null;
  const worktree = text.match(/Worktree:[ \t]*(.+?)[ \t]*$/m)?.[1] ?? null;
  const branch = text.match(/Branch:[ \t]*`?([^\s,`]+)/)?.[1] ?? null;

  // A record about a task opens a line or a sentence (HEAD).
  // A task named inside prose ("(Task 8 review, order h)", "Task 10 waits for …") is not a record.
  // A record runs to the next record or the end of its line; applied in textual order.
  const tasks = {};
  for (const line of text.split("\n")) {
    const heads = [...line.matchAll(HEAD)].map((m) => ({ index: m.index, length: m[0].length, from: m[1] ?? m[3], to: m[2] }));
    heads.forEach((m, i) => {
      // A record runs to the end of its first sentence for a range ("Tasks 1-16: complete. Final review …"),
      // else to the next record or the end of the line.
      const end = heads[i + 1]?.index ?? line.length;
      let body = line.slice(m.index + m.length, end);
      if (m.to) body = body.split(/\.[ \t]/)[0];
      const event = taskEvent(body);
      if (!event) return;
      const from = Number(m.from);
      const to = m.to ? Number(m.to) : from;
      if (to < from || to - from > 200) return;
      for (let n = from; n <= to; n++) {
        tasks[n] = { state: event.state, fix_round: Math.max(tasks[n]?.fix_round ?? 0, event.round ?? 0) };
      }
    });
  }
  return { plan, spec, issue, worktree, branch, tasks };
}

// The state one record sets, or null for notes (minors, parked findings, rulings).
function taskEvent(body) {
  if (/^complete\b/i.test(body)) return { state: "complete" };
  if (/^(minor|parked|ruling|note)\b/i.test(body)) return null;
  const round = body.match(/fix round (\d+)\//);
  if (round) return { state: "review", round: Number(round[1]) };
  if (/\b(BLOCKED|NEEDS_CONTEXT)\b/.test(body)) return { state: "blocked" };
  if (/\breview\b/i.test(body)) return { state: "review" };
  // The implementer's report is always followed by the task review.
  if (/\bimplemented\b|\bDONE(_WITH_CONCERNS)?\b/.test(body)) return { state: "review" };
  if (/\bdispatch(ed|ing)?\b|^running\b/i.test(body)) return { state: "dispatching" };
  return null;
}
