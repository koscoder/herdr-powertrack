// Builds the side panel's state: one work per spec (or per spec-less plan, or per brainstorming
// session that has no spec yet) with its issue, plans, pull requests and sessions. Pure: no I/O,
// no clock; `now` comes in as an argument.
import { ISSUE_ID } from "../parse/spec.mjs";
import { assignPrs } from "./prs.mjs";
import { planView } from "./plans.mjs";
import { pickIssue, issueView } from "./issue.mjs";
import { docDirs, docRelOf } from "../dirs.mjs";
import { sessionsFrom, isLive, makeResolver, linkSession, prEventsOf, trimSlash } from "./sessions.mjs";

const HOUR = 3600000;
const DAY = 24 * HOUR;

const ms = (iso) => (typeof iso === "string" ? Date.parse(iso) : NaN);

// The latest (or earliest) of the given times as an ISO string; null when none is a valid time.
function pickTime(list, earliest = false) {
  let best = NaN;
  for (const iso of list) {
    const t = ms(iso);
    if (Number.isFinite(t) && (!Number.isFinite(best) || (earliest ? t < best : t > best))) best = t;
  }
  return Number.isFinite(best) ? new Date(best).toISOString() : null;
}

const fileName = (rel) => rel.split("/").pop();
// A display name from a doc path: the file name without its date prefix and ".md".
const docName = (rel) => fileName(rel).replace(/\.md$/, "").replace(/^\d{4}-\d\d-\d\d-/, "");
// Issue ids in a PR's title; closed PRs carry none.
const titleIds = (pr) => (pr.state === "closed" ? [] : String(pr.title ?? "").match(ISSUE_ID) ?? []);

// A plan entry for a snapshot whose plan file no scan lists. `synthetic` marks that its added_at is the
// snapshot's seen_at, which a sync refreshes while the ledger exists, so it is no sign of activity.
function planFromSnapshot(snap) {
  const tasks = Object.keys(snap.tasks ?? {}).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
    .map((n) => ({ n, title: "" }));
  return {
    rel: snap.plan, title: docName(snap.plan), spec: snap.spec ?? null, issue: snap.issue ?? null, tasks,
    worktree: snap.worktree ?? null, added_at: snap.seen_at ?? null, synthetic: true,
  };
}

function problemsOf(cache, linear) {
  const errors = [];
  for (const entry of Object.values(cache?.prs ?? {})) {
    if (entry && entry.ok === false && entry.error) errors.push(entry.error);
  }
  if (linear && cache?.issues?.ok === false && cache.issues.error) errors.push(cache.issues.error);
  return [...new Set(errors)];
}

// Works keyed by spec (scanned, or only named by a plan or snapshot) and by spec-less plan, for one repo.
// Plans come from the scan and from snapshots whose plan file the scan does not list.
function repoWorks(sc, repoSnaps) {
  const works = new Map();
  const add = (key, fields) => {
    if (!works.has(key)) works.set(key, { key, repo: sc.repo, repo_name: sc.name, plans: [], links: [], ...fields });
    return works.get(key);
  };
  const specs = new Map((sc.specs ?? []).map((s) => [s.rel, s]));
  for (const s of specs.values()) add(`${sc.repo}#${s.rel}`, { specRel: s.rel, specDoc: s, title: s.title || fileName(s.rel) });
  const scanned = new Set((sc.plans ?? []).map((p) => p.rel));
  const allPlans = [...(sc.plans ?? []), ...[...repoSnaps.values()].filter((sn) => !scanned.has(sn.plan)).map(planFromSnapshot)];
  for (const plan of allPlans.sort((a, b) => fileName(a.rel).localeCompare(fileName(b.rel)))) {
    const snap = repoSnaps.get(plan.rel) ?? null;
    const specRel = plan.spec ?? snap?.spec ?? null;
    const work = specRel
      ? add(`${sc.repo}#${specRel}`, { specRel, specDoc: null, title: docName(specRel) })
      : add(`${sc.repo}#${plan.rel}`, { specRel: null, specDoc: null, title: plan.title || docName(plan.rel) });
    work.plans.push({ plan, snap });
  }
  return [...works.values()];
}

// `live` holds the work's live, strongly linked sessions; `snaps[i]` is the snapshot of `views[i]` (or null).
// Every plan is merged: the last one is, and those before it are merged or left no trace (unknown).
const allMerged = (views) => views.length > 0 && views[views.length - 1].state === "merged"
  && views.every((v) => v.state === "merged" || v.state === "unknown");

function stageOf(views, snaps, hasSpec, live, missing) {
  // done is decided earlier; with declared plans still to write, the next step is planning
  if (allMerged(views)) return missing > 0 ? "planning" : "finishing";
  let at = views.length - 1;
  while (at >= 0 && (views[at].state === "not_started" || views[at].state === "unknown")) at--;
  const started = at >= 0 ? views[at] : null;
  if (started) {
    // The last started plan is merged and another is written after it: that one is being planned.
    if (started.state === "merged" && at < views.length - 1) return "planning";
    if (started.state === "pr_open") return "in_review";
    // Every task is done but the ledger is still there: the whole-branch review is under way.
    if (started.state === "tasks_done") return snaps[at] && !snaps[at].gone_at ? "final_review" : "finishing";
    if (started.state === "running" && started.tasks.some((t) => t.state === "review")) return "review";
    return "executing"; // running or merged
  }
  // Plans whose state nobody can tell, and no one working on them: the stage is unknown too.
  if (views.length > 0) return views.every((v) => v.state === "unknown") && live.length === 0 ? "unknown" : "planning";
  if (hasSpec) return live.some((s) => s.skills.includes("writing-plans")) ? "planning" : "spec";
  return "brainstorming";
}

// Dates the plan files were added; a synthetic plan's date is a sync time, not an addition.
const fileDates = (w) => w.plans.filter(({ plan }) => !plan.synthetic).map(({ plan }) => plan.added_at);
// The same, counting only docs that are not on the base ref: a doc that reached the default branch
// says nothing about whether anyone still works on it.
const offDefault = (doc) => (doc && doc.on_default !== true ? doc.added_at : null);
const activityDates = (w) => [offDefault(w.specDoc), ...w.plans.filter(({ plan }) => !plan.synthetic).map(({ plan }) => offDefault(plan))];

const prLink = (pr, source) => ({ number: pr.number, title: pr.title, state: pr.state, url: pr.url, source, merged_at: pr.merged_at ?? null });

const MAX_PENDING = 20;
const teamOf = (id) => id.split("-")[0];

// Issue ids Linear reported unknown less than a day ago.
function recentMissing(issues, nowMs) {
  const out = new Set();
  const missing = issues?.missing;
  if (!missing || typeof missing !== "object") return out;
  for (const [id, at] of Object.entries(missing)) {
    const t = ms(at);
    if (Number.isFinite(t) && nowMs - t < DAY) out.add(id);
  }
  return out;
}

// Candidates from the strong sources: ledger, spec, plan, and issues created by strongly linked sessions.
function strongCandidates(w, strong) {
  const out = [];
  const add = (id, source) => { if (id) out.push({ id, source }); };
  for (const { snap } of w.plans) add(snap?.issue, "ledger");
  add(w.specDoc?.issue, "spec");
  for (const { plan } of w.plans) add(plan.issue, "plan");
  for (const l of strong) for (const id of l.session.created_ids) add(id, "session");
  return out;
}

// `live`: the session has no end event, its last event is within the liveness window, and no later
// session was recorded in its terminal (after `/clear` or a new `claude` in the same tab, only the
// newest one is). A session without a terminal is judged by the first two conditions only.
const sessionLink = ({ session: s, source, strong }, newestOfTerm, now) => ({
  session_id: s.session_id, term: s.term, cwd: s.cwd, skill: s.skill, last_event_at: s.last_event_at, source, strong,
  live: isLive(s, now) && (s.term === null || newestOfTerm.get(s.term) === s),
});

// Per terminal, the session with the latest last event (on a tie, the one that appeared later).
function newestByTerm(sessions) {
  const out = new Map();
  for (const s of sessions) {
    if (s.term === null) continue;
    const best = out.get(s.term);
    if (!best || !(ms(s.last_event_at) < ms(best.last_event_at))) out.set(s.term, s);
  }
  return out;
}

export function buildState({ events = [], scans = [], snapshots = new Map(), cache = {}, settings = {}, now }) {
  const linear = settings.linear !== false;
  const days = { active: 14, recent: 7, ...settings.days };
  const quietMs = (settings.quietHours ?? 24) * HOUR;
  const nowMs = now.getTime();

  const dirs = docDirs(settings);

  const sessions = sessionsFrom(events, dirs);
  const newestOfTerm = newestByTerm(sessions);
  const { resolve, repoOf, rootOf } = makeResolver(scans, snapshots, dirs);
  const isDoc = (path) => docRelOf(path, dirs) !== null;

  // Works from files, and an index from (repo, doc rel) to work.
  const works = [];
  const byDoc = new Map();
  for (const sc of scans) {
    for (const w of repoWorks(sc, snapshots.get(sc.repo) ?? new Map())) {
      works.push(w);
      if (w.specRel) byDoc.set(`${sc.repo}\n${w.specRel}`, w);
      for (const { plan } of w.plans) byDoc.set(`${sc.repo}\n${plan.rel}`, w);
    }
  }
  const workOf = (doc) => byDoc.get(`${doc.repo}\n${doc.rel}`) ?? null;
  // A cwd links to a snapshot only when the cwd's own worktree root is the snapshot's worktree;
  // the newest mtime breaks ties among snapshots of that worktree. The link is strong only while
  // that ledger exists and changed within days.active; otherwise it is weak. A session whose last
  // event came before the plan file or its ledger first appeared never links to it: a scheduled run
  // or another task's session that happened to end in the same checkout.
  const workOfCwd = (cwd, session) => {
    const root = rootOf(cwd);
    if (!root) return null;
    const last = ms(session?.last_event_at);
    let best = null;
    for (const w of works) {
      for (const { plan, snap } of w.plans) {
        if (!snap?.worktree || trimSlash(snap.worktree) !== root) continue;
        const appeared = Math.min(...[plan.added_at, snap.first_seen_at ?? snap.seen_at].map(ms).filter(Number.isFinite));
        if (Number.isFinite(last) && Number.isFinite(appeared) && last < appeared) continue;
        if (!best || ms(snap.mtime) > ms(best.snap.mtime)) best = { w, snap };
      }
    }
    if (!best) return null;
    const fresh = !best.snap.gone_at && nowMs - ms(best.snap.mtime) <= days.active * DAY;
    return { work: best.w, strong: fresh };
  };
  const provisional = (session) => {
    const repo = session.cwd ? repoOf(session.cwd) : null;
    if (!repo) return null;
    const work = {
      key: `session:${session.session_id}`, repo, repo_name: scans.find((sc) => sc.repo === repo).name,
      specRel: null, specDoc: null, title: null, plans: [], links: [],
    };
    works.push(work);
    return work;
  };

  // Pull requests per repo, across every plan of that repo.
  const prEvents = sessions.flatMap((s) => prEventsOf(s, resolve, dirs));
  const assigned = new Map();
  const createdAt = new Map(); // repo -> Map<PR number, created_at>
  for (const sc of scans) {
    const items = cache?.prs?.[sc.repo]?.items;
    createdAt.set(sc.repo, new Map((Array.isArray(items) ? items : []).filter((p) => p?.created_at).map((p) => [p.number, p.created_at])));
    const plans = works.filter((w) => w.repo === sc.repo).flatMap((w) => w.plans)
      .map(({ plan, snap }) => ({ rel: plan.rel, branch: snap?.branch ?? null }));
    assigned.set(sc.repo, assignPrs(plans, Array.isArray(items) ? items : [], prEvents.filter((e) => e.repo === sc.repo)));
  }

  // The work whose plan holds a PR, per repo and PR number.
  const prWork = new Map();
  for (const [repo, { byPlan }] of assigned) {
    for (const [rel, prs] of byPlan) {
      const work = workOf({ repo, rel });
      if (work) for (const p of prs) prWork.set(`${repo}\n${p.number}`, work);
    }
  }
  const workOfPr = (session, number) => {
    const repo = session.cwd ? repoOf(session.cwd) : null;
    return repo ? prWork.get(`${repo}\n${number}`) ?? null : null;
  };

  // Each session joins exactly one work.
  for (const session of sessions) {
    const link = linkSession(session, { resolve, workOf, provisional, workOfCwd, workOfPr, isDoc });
    if (link) link.work.links.push({ session, source: link.source, strong: link.strong });
  }

  // Weak issue ids (PR titles, first prompts) are trusted only when Linear knows the id, or its team
  // key is the team of a strong id of this build or of a cached issue. The others wait in
  // pending_issue_ids so the next refresh can ask Linear about them.
  const cachedIssues = cache?.issues?.items && typeof cache.issues.items === "object" ? cache.issues.items : {};
  const missing = recentMissing(cache?.issues, nowMs);
  const strongOf = (w) => w.links.filter((l) => l.strong);
  const teams = new Set(Object.keys(cachedIssues).map(teamOf));
  if (linear) for (const w of works) for (const c of strongCandidates(w, strongOf(w))) teams.add(teamOf(c.id));
  const trusted = (id) => !missing.has(id) && (id in cachedIssues || teams.has(teamOf(id)));
  const pending = new Set();

  // Specs another spec of the same repo links to, such as a copy document kept next to its spec.
  const attached = new Set();
  for (const sc of scans) {
    for (const s of sc.specs ?? []) for (const rel of s.refs ?? []) if (rel !== s.rel) attached.add(`${sc.repo}\n${rel}`);
  }

  const listed = [];
  for (const w of works) {
    // A linked spec with no plans and no sessions of its own belongs to the spec that links to it.
    if (w.specRel && attached.has(`${w.repo}\n${w.specRel}`) && w.plans.length === 0 && w.links.length === 0) continue;
    const { byPlan, rest } = assigned.get(w.repo) ?? { byPlan: new Map(), rest: [] };
    const prsOf = (rel) => byPlan.get(rel) ?? [];
    const links = [...w.links].sort((a, b) => ms(b.session.last_event_at) - ms(a.session.last_event_at));
    // A weak link (a read, or a cwd of an old ledger) only lists the session: it adds no issue,
    // approval, stage, liveness or dates.
    const strong = links.filter((l) => l.strong);
    const liveSessions = strong.filter((l) => isLive(l.session, now)).map((l) => l.session);
    // Closed, unmerged PRs say nothing about a plan.
    const hasPr = (rel) => prsOf(rel).some((p) => p.state !== "closed");
    const views = w.plans.map(({ plan, snap }, i) => {
      const laterHasData = w.plans.slice(i + 1).some((p) => p.snap || hasPr(p.plan.rel));
      const untraced = plan.on_default === true && !snap && !hasPr(plan.rel) && strong.length === 0;
      return planView(plan, snap, prsOf(plan.rel), laterHasData || untraced);
    });

    // Plans the spec declares (`Plans: N`); a number below the plans that exist is stale.
    const declared = w.specDoc?.plans_total ?? null;
    const plansTotal = declared !== null && declared >= views.length ? declared : null;
    const planned = [];
    for (let n = views.length + 1; n <= (plansTotal ?? 0); n++) planned.push({ n, title: w.specDoc.plan_titles?.[n - 1] ?? null });

    let issue = null;
    const untrusted = [];
    if (linear) {
      const candidates = strongCandidates(w, strong);
      const weak = (id, source) => {
        if (trusted(id)) candidates.push({ id, source });
        else if (!missing.has(id)) untrusted.push(id);
      };
      for (const v of views) for (const pr of v.prs) for (const id of titleIds(pr)) weak(id, "pr");
      for (const l of strong) for (const id of l.session.prompt_ids) weak(id, "tab");
      issue = issueView(pickIssue(candidates), cachedIssues);
    }
    // The first issue id in the title names the PR's issue; ids from the body do not count.
    const prsUnplanned = issue ? rest.filter((pr) => titleIds(pr)[0] === issue.id).map((pr) => prLink(pr, "issue")) : [];

    const live = liveSessions.length > 0;
    // A brainstorming row exists only while its session is live: one that ended without a spec
    // left nothing to track.
    if (!w.specRel && w.plans.length === 0 && !live) continue;
    const openPrs = [...views.flatMap((v) => v.prs), ...prsUnplanned].filter((p) => p.state === "open");
    const created = createdAt.get(w.repo) ?? new Map();
    const activity = pickTime([
      ...w.plans.map(({ snap }) => snap?.mtime), ...activityDates(w),
      ...strong.map((l) => l.session.last_event_at),
      ...openPrs.map((p) => created.get(p.number)),
    ]);

    let done;
    let doneAt = null;
    if (live) {
      done = false; // nothing is done while a linked session is live
    } else if (issue?.strong && issue.type) {
      done = issue.type === "completed" || issue.type === "canceled";
      if (done) doneAt = activity; // the cache carries no closing time
    } else {
      // No issue, a weak one, or one not in the cache: every plan (none declared is missing) merged
      // and quiet for quietHours.
      const lastChange = pickTime([activity, ...views.map((v) => v.finished_at)]);
      done = planned.length === 0 && allMerged(views)
        && lastChange !== null && nowMs - ms(lastChange) >= quietMs;
      if (done) doneAt = lastChange;
    }

    let status;
    if (done) {
      if (doneAt === null || nowMs - ms(doneAt) > days.recent * DAY) continue;
      status = "done";
    } else {
      const recent = activity !== null && nowMs - ms(activity) <= days.active * DAY;
      if (!live && openPrs.length === 0 && !recent) continue; // hidden
      status = "active";
    }

    // Without a scanned spec (spec-less plan, or a spec only named by plans) the plans' dates stand in.
    const fileStarts = w.specDoc ? [w.specDoc.added_at] : fileDates(w);
    const started_at = pickTime([...fileStarts, ...strong.map((l) => l.session.started_at)], true);

    for (const id of untrusted) if (pending.size < MAX_PENDING) pending.add(id);
    listed.push({
      key: w.key,
      repo: w.repo,
      repo_name: w.repo_name,
      title: w.title ?? issue?.id ?? "Brainstorming",
      spec: w.specRel ? { path: w.specRel, approved: views.length > 0 || strong.some((l) => l.session.skills.includes("writing-plans")) } : null,
      issue,
      plans: views,
      plans_total: plansTotal,
      plans_planned: planned,
      prs_unplanned: prsUnplanned,
      sessions: links.map((l) => sessionLink(l, newestOfTerm, now)),
      stage: done ? "done" : stageOf(views, w.plans.map(({ snap }) => snap), Boolean(w.specRel), liveSessions, planned.length),
      status,
      started_at,
      updated_at: activity,
      done_at: doneAt,
    });
  }

  const newestFirst = (field) => (a, b) => (ms(b[field]) || 0) - (ms(a[field]) || 0);
  return {
    version: 1,
    built_at: now.toISOString(),
    problems: problemsOf(cache, linear),
    repos: scans.map((sc) => ({ path: sc.repo, name: sc.name })),
    works: [
      ...listed.filter((w) => w.status === "active").sort(newestFirst("updated_at")),
      ...listed.filter((w) => w.status === "done").sort(newestFirst("done_at")),
    ],
    pending_issue_ids: [...pending],
  };
}
