import { docDirs, docRelOf } from "./powertrack/dirs.mjs";

// Display rules for the Superpowers panel: pure functions over state.json and Herdr's agent list.
// Imports only the pure powertrack/dirs.mjs (no herdr, no gpui-kit, no Node), so every rule is testable without a window.

const AGENT_STATUSES = new Set(["working", "blocked", "done", "idle"]);
const MARKS = { merged: "done", tasks_done: "done", running: "running", pr_open: "running", not_started: "pending", unknown: "unknown" };
const TASK_LABELS = { complete: "done", review: "review", implemented: "implemented", dispatching: "in progress", blocked: "blocked", pending: "" };

// The parsed state, or null for missing, empty, unreadable text and any version but 1.
export function parseState(text) {
  if (typeof text !== "string" || text.trim() === "") return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || data.version !== 1) return null;
  return data;
}

// Repos for the filter, by name, each path once.
export function repoChoices(state) {
  const seen = new Set();
  const out = [];
  for (const r of state?.repos ?? []) {
    if (seen.has(r.path)) continue;
    seen.add(r.path);
    out.push({ path: r.path, name: r.name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// `repoPath` null means every repo. Order is the order of state.works.
export function visibleWorks(state, repoPath) {
  const out = { active: [], recent: [] };
  for (const work of state?.works ?? []) {
    if (repoPath !== null && work.repo !== repoPath) continue;
    (work.status === "done" ? out.recent : out.active).push(work);
  }
  return out;
}

// The work's sessions with the status, label and pane of the agent in the same terminal. Only a live
// link (`live === true`; state files older than the field have none) is joined: an ended or older
// session's terminal may hold another agent now. Order: live sessions with an agent, live ones
// without, then the rest (labelled `ended`), each group in its own order.
export function joinSessions(work, agents) {
  const byAddress = new Map((agents ?? []).map((a) => [a.address, a]));
  const views = (work.sessions ?? []).map((s) => {
    const live = s.live === true;
    const agent = live && s.term ? byAddress.get(s.term) : undefined;
    return {
      session_id: s.session_id,
      term: s.term,
      strong: s.strong,
      status: agent && AGENT_STATUSES.has(agent.status) ? agent.status : null,
      label: agent ? sessionLabel(agent) : live ? "session" : "ended",
      pane: agent?.pane ?? null,
      group: agent ? 0 : live ? 1 : 2,
    };
  });
  return [0, 1, 2].flatMap((g) => views.filter((v) => v.group === g)).map(({ group, ...v }) => v);
}

// What an agent wrote as its terminal's title (Claude Code: the session's name), without the status
// glyph or spinner before it; null when it says nothing: empty, the program's name, a path,
// user@host or the terminal's address. The same rule as Herdr's Agents panel.
function agentTitle(agent) {
  const raw = String(agent.title ?? "");
  const title = raw.replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}]+/u, "").trim();
  if (!title || title === agent.address || title.includes("@")) return null;
  if (/^[~/]|^[A-Za-z]:\\/.test(raw.replace(/^[^\p{L}\p{N}~/]+/u, ""))) return null;
  const { name, key } = agent.program ?? {};
  return title === name || title.toLowerCase() === key ? null : title;
}

// A named tab's name; for an unnamed tab (called by its number) the agent's own title, else the
// space and the tab number.
function sessionLabel(agent) {
  const tab = String(agent.tab_name ?? "");
  if (!/^\d+$/.test(tab)) return tab || agentTitle(agent) || "session";
  return agentTitle(agent) ?? (agent.space_name ? `${agent.space_name} · tab ${tab}` : `tab ${tab}`);
}

// A strong, live session is waiting for the person.
export function needsYou(work, agents) {
  return joinSessions(work, agents).some((s) => s.strong && s.status === "blocked");
}

export function issueChip(work) {
  const issue = work.issue;
  if (!issue) return null;
  return { id: issue.id, status: issue.status, weak: issue.strong === false };
}

// Index of the plan the work is at: the last one that has started (neither not_started nor
// unknown), or the one after it when that one is merged and another is written; -1 when none has started.
export function activePlanIndex(work) {
  const plans = work.plans ?? [];
  for (let i = plans.length - 1; i >= 0; i--) {
    if (plans[i].state === "not_started" || plans[i].state === "unknown") continue;
    return plans[i].state === "merged" && i < plans.length - 1 ? i + 1 : i;
  }
  return -1;
}

// How many plans the work has: the number its spec declares when that is known, else the plan files.
export const planTotal = (work) => Math.max((work.plans ?? []).length, work.plans_total ?? 0);

// Rows for the declared plans nobody has written yet.
export const plannedRows = (work) => (work.plans_planned ?? []).map((p) => ({ number: String(p.n), title: cleanTitle(p.title) || "Not planned yet" }));

const counter = (plan) => `${plan.done}/${plan.total}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function summaryLine(work) {
  const plans = work.plans ?? [];
  const idx = activePlanIndex(work);
  const plan = idx >= 0 ? plans[idx] : null;
  const total = planTotal(work);
  const merged = plans.filter((p) => p.state === "merged").length;
  const blocked = plan?.tasks.find((t) => t.state === "blocked");
  const head = plan ? `Plan ${idx + 1} of ${total} · ${counter(plan)} tasks${blocked ? ` · task ${blocked.n} blocked` : ""}` : null;
  switch (work.stage) {
    case "brainstorming":
      return "Brainstorming";
    case "spec":
      return work.spec?.approved ? "Spec approved" : "Writing spec";
    case "planning":
      // The plans before this one are merged and nobody has started it yet.
      if (plan && plan.state !== "merged" && merged > 0) return head;
      // The spec declares more plans than exist.
      if (total > plans.length) return merged > 0 ? `${merged} of ${total} plans merged` : `Planning · ${plans.length} of ${total} plans`;
      return plans.length > 0 ? `Planning · ${plural(plans.length, "plan")}` : "Planning";
    case "executing":
      return head ?? "Executing";
    case "review": {
      if (!head) return "Review";
      const round = Math.max(0, ...plan.tasks.filter((t) => t.state === "review").map((t) => t.fix_round ?? 0));
      return `${head} · review${round > 0 ? `, round ${round}` : ""}`;
    }
    case "finishing":
      if (plans.length > 0 && plans.every((p) => p.state === "merged")) {
        // "All" only when the spec says how many there are.
        return work.plans_total ? `All ${plural(plans.length, "plan")} merged` : `${plural(plans.length, "plan")} merged`;
      }
      return head ? `${head} · finishing` : "Finishing";
    case "final_review":
      return head ? `${head} · final review` : "Final review";
    case "in_review": {
      if (!plan) return "In review";
      const open = plan.prs.find((p) => p.state === "open");
      return `Plan ${idx + 1} of ${total} · ${open ? `PR #${open.number} open` : "in review"}`;
    }
    case "done":
      return "Done";
    default:
      return "No activity data";
  }
}

export function formatDuration(startIso, endIso, now) {
  if (!startIso) return "";
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const minutes = Math.max(0, Math.floor((end - start) / 60000));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

// A PR link is weak when it was found only by its branch name.
const prView = (pr) => ({ number: pr.number, state: pr.state, url: pr.url ?? "", weak: pr.source === "branch" });

export function planLine(plan, now) {
  return {
    mark: MARKS[plan.state] ?? "unknown",
    counter: plan.state === "unknown" ? "—" : counter(plan),
    prs: (plan.prs ?? []).map(prView),
    duration: formatDuration(plan.started_at, plan.finished_at, now),
  };
}

// Theme colour name for a plan or task mark.
export function markColor(mark) {
  return { done: "done", running: "working", blocked: "blocked" }[mark] ?? "dim";
}

const TASK_MARKS = { complete: "done", pending: "pending", blocked: "blocked" };

// A run of finished tasks this long or longer folds into one row.
const DONE_FOLD = 3;

// Rows for a plan's tasks: one per task that has started, one per run of consecutive pending
// tasks, and one per run of DONE_FOLD or more consecutive finished tasks, numbered "A–B" (or "A").
export function taskRows(plan) {
  const out = [];
  let run = null;
  const flush = () => {
    if (!run) return;
    if (run.state === "pending") out.push({ mark: "pending", number: span(run.tasks), label: "" });
    else if (run.tasks.length >= DONE_FOLD) out.push({ mark: "done", number: span(run.tasks), label: taskLabel(run.tasks[0]) });
    else out.push(...run.tasks.map(taskRow));
    run = null;
  };
  for (const task of plan?.tasks ?? []) {
    if (task.state === "pending" || task.state === "complete") {
      if (run?.state !== task.state) { flush(); run = { state: task.state, tasks: [] }; }
      run.tasks.push(task);
      continue;
    }
    flush();
    out.push(taskRow(task));
  }
  flush();
  return out;
}

const taskRow = (task) => ({ mark: TASK_MARKS[task.state] ?? "running", number: String(task.n), label: taskLabel(task) });
const span = (tasks) => {
  const first = tasks[0].n, last = tasks[tasks.length - 1].n;
  return first === last ? String(first) : `${first}–${last}`;
};

export const prText = (pr) => `#${pr.number} ${pr.state}`;

// What stands in the PR place of a plan line (from planLine) with no PR: a dash once the plan has started.
export function prPlaceholder(line) {
  return line.prs.length === 0 && (line.mark === "done" || line.mark === "running") ? "—" : "";
}

// A PR's text and colour; one found only by its branch name reads as a guess.
export function prChip(pr) {
  return pr.weak ? { text: `${prText(pr)}?`, color: "dim" } : { text: prText(pr), color: "muted" };
}

// The work's PRs that belong to no plan, each with its number, chip and url.
export function otherPrs(work) {
  return (work.prs_unplanned ?? []).map((pr) => ({ number: pr.number, chip: prChip(prView(pr)), url: pr.url ?? "" }));
}

// Titles come from Markdown headings: drop the code backticks.
export const cleanTitle = (text) => String(text ?? "").replace(/`/g, "").trim();

// A plan's title without the trailing "Implementation Plan" every Superpowers plan heading carries
// (and the dash or colon before it); a title that is nothing else stays.
const planTitle = (text) => {
  const title = cleanTitle(text);
  return title.replace(/\s*[—–:-]?\s*implementation plan$/i, "").trim() || title;
};

// A plan's label number (1-based) and display title; without a title, its file name
// without the date prefix and `.md`.
export function planHead(plan, index) {
  const title = planTitle(plan.title) || fileName(plan.path).replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}-/, "");
  return { number: String(index + 1), title };
}

// Where a plan file is: in its worktree when it has one, else in the work's repo.
export const planFile = (work, plan) => repoFile(plan.worktree || work.repo, plan.path);

// Arguments of the `tab.new` that opens a terminal where a plan is worked on: its worktree, else
// the work's repo; the tab is named after the work's issue when that link is strong. Null without a folder.
export function planTerminal(work, plan) {
  const folder = plan.worktree || work.repo;
  if (!folder) return null;
  return work.issue?.strong && work.issue.id ? { folder, name: work.issue.id } : { folder };
}

// Where the spec file is: in the worktree of the first plan that has one (a spec written on a
// branch exists only there), else in the work's repo.
export const specFile = (work) => repoFile((work.plans ?? []).find((p) => p.worktree)?.worktree || work.repo, work.spec.path);

// The keys of `list` that still name a work in the state.
export function pruneKeys(list, state) {
  const keys = new Set((state?.works ?? []).map((w) => w.key));
  return (Array.isArray(list) ? list : []).filter((k) => keys.has(k));
}

// Whether any of these works shows a duration that grows with time.
export function runningDurations(works) {
  return works.some((w) => (w.started_at && !w.done_at) || (w.plans ?? []).some((p) => p.started_at && !p.finished_at));
}

// A joined session (from joinSessions): label text, label colour and dot colour, by theme names.
export function sessionChip(session) {
  return {
    text: session.strong ? session.label : `${session.label}?`,
    color: session.strong ? "foreground" : "dim",
    dot: session.strong ? session.status ?? "dim" : "dim",
  };
}

// An issue chip's ID text and colour; a weak link reads as a guess.
export function issueText(chip) {
  return chip.weak ? { text: `${chip.id}?`, color: "dim" } : { text: chip.id, color: "accent" };
}

export const fileName = (path) => String(path).split("/").filter(Boolean).pop() ?? "";

// A path relative to the repo, made absolute.
export const repoFile = (repo, rel) => `${repo.replace(/\/+$/, "")}/${rel.replace(/^\/+/, "")}`;

// A copy of `list` with `key` added, or removed when present.
export function toggleKey(list, key) {
  const keys = Array.isArray(list) ? list : [];
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
}

// The repo filter's label: the chosen repo's name, its folder name when unknown, `All` for every repo.
export function repoLabel(state, repoPath) {
  if (repoPath === null) return "All";
  return (state?.repos ?? []).find((r) => r.path === repoPath)?.name ?? fileName(repoPath);
}

export function taskLabel(task) {
  const label = TASK_LABELS[task.state] ?? "";
  return task.state === "review" && task.fix_round > 0 ? `${label} · round ${task.fix_round}` : label;
}

export function problemLine(state, runError) {
  if (runError) return runError;
  const problems = state?.problems ?? [];
  if (problems.length === 0) return null;
  const extra = problems.length - 2;
  return problems.slice(0, 2).join(" · ") + (extra > 0 ? ` (+${extra} more)` : "");
}

// Per Linear issue, for the Linear mod: only works whose issue link is strong.
export function byIssue(state, agents) {
  const addresses = new Set((agents ?? []).map((a) => a.address));
  const out = {};
  for (const work of state?.works ?? []) {
    if (!work.issue?.strong || out[work.issue.id]) continue;
    const plans = work.plans ?? [];
    const idx = activePlanIndex(work);
    const seen = new Set();
    const prs = [];
    for (const pr of [...plans.flatMap((p) => p.prs ?? []), ...(work.prs_unplanned ?? [])]) {
      if (seen.has(pr.number)) continue;
      seen.add(pr.number);
      prs.push({ number: pr.number, state: pr.state });
    }
    const live = (work.sessions ?? []).find((s) => s.strong && s.live === true && s.term && addresses.has(s.term));
    out[work.issue.id] = {
      stage: work.stage,
      plan: `${idx + 1}/${planTotal(work)}`,
      tasks: idx >= 0 ? counter(plans[idx]) : "",
      prs,
      terminal: live ? live.term : null,
    };
  }
  return out;
}

const trimSlashes = (path) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

// Whether `folder` is `repo` or inside it, on a path-segment boundary (/a/b holds /a/b/c, not /a/bc).
function contains(repo, folder) {
  const r = trimSlashes(repo), f = trimSlashes(folder);
  return f === r || f.startsWith(r === "/" ? "/" : `${r}/`);
}

// The repo shown before the person picks one: the choice holding the focused terminal's folder,
// else the one holding the active space's folder (the longest path wins); null (All) when none does.
export function defaultRepo(choices, cwd, folder) {
  for (const where of [cwd, folder]) {
    if (typeof where !== "string" || where === "") continue;
    let best = null;
    for (const { path } of choices ?? []) {
      if (typeof path !== "string" || path === "" || !contains(path, where)) continue;
      if (best === null || trimSlashes(path).length > trimSlashes(best).length) best = path;
    }
    if (best !== null) return best;
  }
  return null;
}

// The repo filter: the saved choice ("" for All, or a path among the choices), else the default rule
// (nothing chosen yet, or a chosen repo that is no longer listed).
export function repoFilter(pref, choices, cwd, folder) {
  if (pref === "") return null;
  if (typeof pref === "string" && (choices ?? []).some((c) => c.path === pref)) return pref;
  return defaultRepo(choices, cwd, folder);
}

// settings.json as an object: {} for missing or blank text, null for text that is not a JSON object.
function settingsObject(text) {
  if (typeof text !== "string" || text.trim() === "") return {};
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

// Whether the collector asks Linear: on unless settings.json says `"linear": false` (a broken
// file means defaults to the collector, so Linear on).
export const linearEnabled = (text) => settingsObject(text)?.linear !== false;

// settings.json text with `linear` set and every other key kept, as 2-space JSON; null when the
// file holds something that is not a JSON object (it is never overwritten).
export function settingsWithLinear(text, on) {
  const data = settingsObject(text);
  return data === null ? null : `${JSON.stringify({ ...data, linear: on }, null, 2)}\n`;
}

// The value published for other mods under powertrack.byIssue: nothing while Linear is off.
export const sharedByIssue = (state, agents, linearOn) => (linearOn ? byIssue(state, agents) : {});

// The first non-blank line of a text (trimmed), or null.
export const firstLine = (text) => String(text ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? null;

// Text as a Markdown code block, fenced longer than any backtick run inside it.
export function codeBlock(text) {
  const body = String(text ?? "").replace(/\n$/, "");
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${body}\n${fence}`;
}

// Whether a copy of the mod is on screen (for refreshing). `overlay`: it is an overlay; `panelCopy`:
// it is the copy of the side panel's powertrack block; `panelActive`: the panel is visible and that
// block is its stack's active child; `paneInFocusedTab`: a powertrack pane is in the focused tab.
// A copy cannot tell which pane is its own, so for a pane or tab copy "a powertrack pane is in the
// focused tab" stands in for "mine is"; the shared refresh limits bound what a wrong guess costs.
export function copyShown({ overlay, panelCopy, panelActive, paneInFocusedTab }) {
  if (overlay) return true;
  if (panelCopy) return Boolean(panelActive);
  return Boolean(paneInFocusedTab);
}

// "loading" | "node" | "hooks" | "list". `doctorFailure`: how the last `doctor --json` run failed
// ("start": node could not start; "other": a timeout, a crash, unreadable output; null: it ran).
// Only a node that cannot start leads to the Node screen; other failures keep the last doctor result.
export function screenOf({ preview, doctor, doctorFailure, hasState }) {
  if (preview) return preview.setup === "node" || preview.setup === "hooks" ? preview.setup : "list";
  if (doctorFailure === "start" || doctor?.node?.ok === false) return "node";
  if (!doctor) return hasState ? "list" : "loading";
  return (doctor.hooks?.installed ?? 0) < (doctor.hooks?.total ?? 0) ? "hooks" : "list";
}

// Why an exec of the collector rejected: "timeout" when it says so or took (almost) the whole
// timeout, else "start" (the program could not start).
export function execFailure(message, elapsedMs, timeoutMs) {
  if (/time[sd]?\s*out/i.test(String(message ?? ""))) return "timeout";
  return elapsedMs >= timeoutMs * 0.95 ? "timeout" : "start";
}

// A link target that may be opened: https URLs only, else null.
export const safeUrl = (url) => (typeof url === "string" && url.startsWith("https://") ? url : null);

// ---- the Markdown viewer (a copy of the mod given `props: { file }`) ----

// The file a copy was asked to show, or null for a copy that is not a viewer.
export const viewerProps = (p) => (typeof p?.file === "string" && p.file.trim() !== "" ? p.file : null);

// Id of the tab named `name` in the shown space, or null: a file's viewer tab is found by its name.
export function fileTab(spaces, name) {
  const space = (spaces ?? []).find((s) => s.active);
  return (space?.tabs ?? []).find((tab) => tab.named !== false && tab.name === name)?.id ?? null;
}

// Whether spec and plan files open in Herdr (the default) or in the system's app.
export const opensInHerdr = (prefs) => prefs?.systemFiles !== true;

// The spec and plan folders from settings.json text (same rules as the collector); missing or
// broken text gives the defaults.
export const linkDirs = (settingsText) => docDirs(settingsObject(settingsText) ?? {});

// The file a Cmd-click on a terminal link opens in the viewer, or null to let the next handler
// (in the end the editor) have it: a local .md path in a configured spec or plan folder, with the
// viewer setting on. mod.json hands every .md link to link.js; the folders are checked here.
export function linkTarget(link, prefs, dirs = docDirs()) {
  if (link?.kind !== "file" || typeof link.path !== "string") return null;
  if (!docRelOf(link.path, dirs) || !opensInHerdr(prefs)) return null;
  return link.path;
}

// The program a file opens with: the Editor setting (a command such as `zed` or `open -a "Zed Preview"`,
// split on spaces, quotes keep spaces in an argument) with the file as its last argument; empty: `open`,
// the system's app. No shell runs it.
export function editorCommand(prefs, path) {
  const text = typeof prefs?.editor === "string" ? prefs.editor : "";
  const words = [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  if (words.length === 0) return { cmd: "open", args: [path] };
  return { cmd: words[0], args: [...words.slice(1), path] };
}
