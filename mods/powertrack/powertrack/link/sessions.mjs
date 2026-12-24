// Claude Code sessions from hook events, and where their file paths and pull requests point. Pure: no I/O.
import { DEFAULT_DIRS, docKind, docRelOf, ledgerFolderOf } from "../dirs.mjs";

const LIVE_MS = 12 * 3600000;
const isPlanFile = (path, dirs) => docKind(docRelOf(path, dirs), dirs) === "plan";

const strings = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === "string" && x) : []);

// One record per session, in order of first appearance. `events` must be ascending by `t`.
// skill is the last Superpowers skill, skills every skill it ran (first use order); prompt_ids holds
// the ids of the session's first recorded prompt; created_ids the issues the session created through
// Linear after its first write to a plan file.
export function sessionsFrom(events, dirs = DEFAULT_DIRS) {
  const byId = new Map();
  const seen = new Map(); // session id -> { prompt, planWrite }
  for (const ev of events) {
    if (!ev || typeof ev.s !== "string" || !ev.s || typeof ev.t !== "string") continue;
    let s = byId.get(ev.s);
    if (!s) {
      s = {
        session_id: ev.s, term: null, cwd: null, skill: null, skills: [], started_at: ev.t, last_event_at: ev.t, ended: false,
        writes: [], reads: [], prompt_ids: [], created_ids: [], prs: [],
      };
      byId.set(ev.s, s);
      seen.set(ev.s, { prompt: false, planWrite: false });
    }
    const flags = seen.get(ev.s);
    s.last_event_at = ev.t;
    if (typeof ev.term === "string" && ev.term) s.term = ev.term;
    if (typeof ev.cwd === "string" && ev.cwd) s.cwd = ev.cwd;
    switch (ev.e) {
      case "start": s.ended = false; break; // a resumed session starts again
      case "end": s.ended = true; break;
      case "skill":
        if (typeof ev.skill === "string" && ev.skill) {
          s.skill = ev.skill;
          if (!s.skills.includes(ev.skill)) s.skills.push(ev.skill);
        }
        break;
      case "prompt":
        if (!flags.prompt) { s.prompt_ids = strings(ev.ids); flags.prompt = true; }
        break;
      case "file": {
        if (typeof ev.path !== "string" || !ev.path) break;
        if (ev.op === "write") {
          s.writes.push({ t: ev.t, path: ev.path });
          if (isPlanFile(ev.path, dirs)) flags.planWrite = true;
        } else if (ev.op === "read") s.reads.push({ t: ev.t, path: ev.path });
        break;
      }
      case "issue":
        if (ev.op === "create" && flags.planWrite) {
          for (const id of strings(ev.ids)) if (!s.created_ids.includes(id)) s.created_ids.push(id);
        }
        break;
      case "pr":
        if (Number.isFinite(ev.number)) s.prs.push({ t: ev.t, number: ev.number });
        break;
    }
  }
  return [...byId.values()];
}

export function isLive(session, now) {
  const last = Date.parse(session.last_event_at);
  return !session.ended && Number.isFinite(last) && now.getTime() - last < LIVE_MS;
}

export function within(path, root) {
  if (typeof path !== "string" || typeof root !== "string" || !root) return false;
  return path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
}

export const trimSlash = (p) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);

// `resolve(path)` gives { repo, rel, ledger } | null. The repo is the scanned repo with the deepest
// worktree containing the path. A doc maps to its rel; a ledger to the plan named after its folder,
// among scanned plans and plans known only from snapshots.
// `rootOf(path)` gives that deepest worktree's path; `repoOf(path)` its repo.
export function makeResolver(scans, snapshots = new Map(), dirs = DEFAULT_DIRS) {
  const roots = [];
  const planByDir = new Map(); // repo -> Map<folder name, plan rel>
  for (const sc of scans) {
    const trees = Array.isArray(sc.worktrees) && sc.worktrees.length ? sc.worktrees.map((w) => w.path) : [sc.repo];
    for (const path of trees) if (typeof path === "string" && path) roots.push({ path: trimSlash(path), repo: sc.repo });
    const rels = [...(sc.plans ?? []).map((p) => p.rel), ...(snapshots.get(sc.repo)?.keys() ?? [])];
    planByDir.set(sc.repo, new Map(rels.map((rel) => [rel.split("/").pop().replace(/\.md$/, ""), rel])));
  }
  roots.sort((a, b) => b.path.length - a.path.length);

  const rootEntry = (path) => roots.find((r) => within(path, r.path)) ?? null;
  const repoOf = (path) => rootEntry(path)?.repo ?? null;
  const rootOf = (path) => rootEntry(path)?.path ?? null;
  const resolve = (path) => {
    const repo = repoOf(path);
    if (!repo) return null;
    const doc = docRelOf(path, dirs);
    if (doc) return { repo, rel: doc, ledger: false };
    const dir = ledgerFolderOf(path);
    const rel = dir ? planByDir.get(repo).get(dir) : null;
    return rel ? { repo, rel, ledger: true } : null;
  };
  return { resolve, repoOf, rootOf };
}

// The work a session belongs to, by the first rule that fires:
//   1. its latest write to a spec, plan or ledger ("write", strong);
//   2. a pull request it created belongs to a plan of a work ("pr", strong): a session that wrote its
//      docs some way the hook cannot see still lands on its work;
//   3. it ran brainstorming and wrote no spec or plan: its own provisional work ("cwd", strong);
//   4. its cwd's worktree is a snapshot's worktree ("cwd"; strong only while that ledger exists and
//      changed recently, see `workOfCwd`);
//   5. its latest read of a spec or plan ("read", weak), only when the session wrote nothing at all.
// `workOf(doc)` maps a resolved path to a work; `provisional(session)` creates the provisional work
// (null when the session is outside every scanned repo); `workOfCwd(cwd, session)` maps the
// session's cwd to { work, strong } or null; `workOfPr(session, number)` maps a PR the session created to the work
// whose plan holds it, or null; `isDoc(path)` tells a spec or plan file.
const isDefaultDoc = (path) => docRelOf(path, DEFAULT_DIRS) !== null;
export function linkSession(session, { resolve, workOf, provisional, workOfCwd, workOfPr = () => null, isDoc = isDefaultDoc }) {
  const latest = (list) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const doc = resolve(list[i].path);
      const work = doc && workOf(doc);
      if (work) return work;
    }
    return null;
  };
  const written = latest(session.writes);
  if (written) return { work: written, source: "write", strong: true };
  for (let i = session.prs.length - 1; i >= 0; i--) {
    const work = workOfPr(session, session.prs[i].number);
    if (work) return { work, source: "pr", strong: true };
  }
  if (session.skills.includes("brainstorming") && !session.writes.some((w) => isDoc(w.path))) {
    const own = provisional(session);
    if (own) return { work: own, source: "cwd", strong: true };
  }
  const byCwd = session.cwd ? workOfCwd(session.cwd, session) : null;
  if (byCwd) return { work: byCwd.work, source: "cwd", strong: byCwd.strong };
  if (session.writes.length > 0) return null;
  const docs = session.reads.filter((r) => isDoc(r.path));
  const readOne = latest(docs);
  return readOne ? { work: readOne, source: "read", strong: false } : null;
}

// For each `gh pr create` of the session: the plan it was running, i.e. the plan whose ledger it last
// wrote before the event, else the plan it last read or wrote before the event.
export function prEventsOf(session, resolve, dirs = DEFAULT_DIRS) {
  const files = [...session.writes.map((f) => ({ ...f, write: true })), ...session.reads]
    .sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const out = [];
  for (const pr of session.prs) {
    let ledgerPlan = null;
    let anyPlan = null;
    for (const f of files) {
      if (f.t > pr.t) break;
      const doc = resolve(f.path);
      if (!doc || docKind(doc.rel, dirs) !== "plan") continue;
      anyPlan = doc;
      if (doc.ledger && f.write) ledgerPlan = doc;
    }
    const plan = ledgerPlan ?? anyPlan;
    if (plan) out.push({ repo: plan.repo, number: pr.number, plan: plan.rel });
  }
  return out;
}
