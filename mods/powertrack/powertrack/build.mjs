// Build and refresh: wires the collector modules together with locking and atomic writes.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { paths } from "./paths.mjs";
import { loadSettings } from "./settings.mjs";
import { readEvents } from "./events.mjs";
import { listWorktrees, mainRepo } from "./git.mjs";
import { scanRepo } from "./scan.mjs";
import { DEFAULT_DIRS, LEDGER_ROOTS, docDirs, docPathspecs } from "./dirs.mjs";
import { loadSnapshots, syncSnapshots } from "./snapshots.mjs";
import { defaultRun, fetchIssues, fetchPrs, loadCache, saveCache } from "./remote.mjs";
import { buildState } from "./link/works.mjs";
import { isLive, sessionsFrom } from "./link/sessions.mjs";

const STALE_LOCK_MS = 60_000;
const MAX_LOCK_ATTEMPTS = 3;

const rm = (file) => { try { unlinkSync(file); } catch { /* already gone */ } };

// Real path of `path`. A path that does not exist yet keeps its missing tail
// appended to the real path of its nearest existing parent. Anything odd is returned unchanged.
export function normalizePath(path) {
  if (typeof path !== "string" || !isAbsolute(path)) return path;
  try {
    let head = resolve(path);
    const tail = [];
    while (!existsSync(head)) {
      const parent = dirname(head);
      if (parent === head) return path;
      tail.unshift(basename(head));
      head = parent;
    }
    return join(realpathSync(head), ...tail);
  } catch {
    return path;
  }
}

const normalizeEvent = (ev) => ({
  ...ev,
  ...(typeof ev.cwd === "string" ? { cwd: normalizePath(ev.cwd) } : {}),
  ...(typeof ev.path === "string" ? { path: normalizePath(ev.path) } : {}),
});

const readText = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

// A lock is stale when its owner process is gone, or (fallback) when it is older than 60 seconds.
// Text that names no pid (empty or unparsable) is never stale by content: only the age rule applies.
function isStale(lockPath, text) {
  if (text === null) return false;
  const pid = /^(\d+) /.exec(text)?.[1];
  if (pid !== undefined && !pidAlive(Number(pid))) return true;
  try { return Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS; } catch { return false; }
}

// Creates the lock holding `token` in one step: the token goes to a temp file that is then hard-linked
// to the lock path, so the lock never exists without its content. Returns false when the lock exists.
function createLock(lockPath, token) {
  const tmp = `${lockPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, token, { flag: "wx" });
  try {
    linkSync(tmp, lockPath);
    return true;
  } catch (err) {
    if (err.code === "EEXIST") return false;
    throw err;
  } finally {
    rm(tmp);
  }
}

// Takes the lock and returns our token, or null when someone else holds it. A stale lock is moved
// aside atomically (and put back if it turned out to be a fresh one), then the lock is taken with
// the same exclusive link as any fresh acquire, so two takers cannot both win.
function acquire(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = `${process.pid} ${randomBytes(8).toString("hex")}\n`;
  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt++) {
    if (createLock(lockPath, token)) return token;
    const seen = readText(lockPath);
    if (seen !== null && !isStale(lockPath, seen)) return null;
    const grave = `${lockPath}.${process.pid}.stale`;
    try { renameSync(lockPath, grave); } catch { continue; } // someone else moved it: try again
    if (readText(grave) !== seen) { // we moved a lock that was not the stale one
      try { linkSync(grave, lockPath); } catch { /* lock was retaken meanwhile */ }
      rm(grave);
      return null;
    }
    rm(grave);
  }
  return null;
}

// Runs `fn` while holding the lock file. Returns false, without running `fn`, when another live
// holder has it. The lock is released afterwards, only if it still carries our token.
export function withLock(lockPath, fn) {
  const token = acquire(lockPath);
  if (token === null) return false;
  try {
    fn();
    return true;
  } finally {
    if (readText(lockPath) === token) rm(lockPath);
  }
}

const POLL_MS = 100;
const blockingSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Like withLock, but polls for up to `waitMs` while the lock is busy.
export function withLockWait(lockPath, fn, { waitMs = 15_000, sleep = blockingSleep } = {}) {
  for (let waited = 0; ; waited += POLL_MS) {
    if (withLock(lockPath, fn)) return true;
    if (waited >= waitMs) return false;
    sleep(POLL_MS);
  }
}

// Main repositories known from the event cwds and from the PR cache keys. Missing folders are skipped.
function knownRepos(events, cache) {
  const repos = new Set();
  const seen = new Map();
  const add = (cwd) => {
    if (typeof cwd !== "string" || !cwd) return;
    if (!seen.has(cwd)) seen.set(cwd, mainRepo(cwd));
    const repo = seen.get(cwd);
    if (repo) repos.add(repo);
  };
  for (const ev of events) add(ev.cwd);
  for (const key of Object.keys(cache.prs ?? {})) add(key);
  return repos;
}

const isDir = (path) => { try { return statSync(path).isDirectory(); } catch { return false; } };
// Folders whose presence in a worktree makes the repository tracked: every configured spec and plan
// folder, both ledger roots, and the parent of a default folder in use (so a bare docs/superpowers
// still counts, as before folders were configurable).
function markerFolders(dirs) {
  const defaults = [...DEFAULT_DIRS.specs, ...DEFAULT_DIRS.plans];
  const used = docPathspecs(dirs);
  const parents = used.filter((d) => defaults.includes(d)).map((d) => dirname(d));
  return [...new Set([...used, ...LEDGER_ROOTS, ...parents])];
}
const hasDocsFolder = (trees, dirs) => {
  const folders = markerFolders(dirs);
  return trees.some((t) => folders.some((f) => isDir(join(t.path, f))));
};
const scanFound = (scan) => scan.specs.length > 0 || scan.plans.length > 0 || scan.ledgers.length > 0;
const treesOf = (repo, scan) => (scan?.worktrees?.length ? scan.worktrees : [{ path: repo }]);

// Main repositories of live sessions (no end event, last event under 12 hours old) that ran brainstorming.
function brainstormRepos(events, now, dirs) {
  const repos = new Set();
  for (const s of sessionsFrom(events, dirs)) {
    if (!s.cwd || !s.skills.includes("brainstorming") || !isLive(s, now)) continue;
    const repo = mainRepo(s.cwd);
    if (repo) repos.add(repo);
  }
  return repos;
}

// A repository is tracked when its scan finds a spec, plan or ledger, when it has stored snapshots,
// when one of its worktrees has a spec, plan or ledger folder (see markerFolders), or when a live
// session is brainstorming in it. Others are left out entirely.
function isTracked(env, repo, settings, now, brainstorming, dirs) {
  if (brainstorming.has(repo)) return true;
  const trees = listWorktrees(repo);
  if (hasDocsFolder(trees.length ? trees : [{ path: repo }], dirs)) return true;
  if (loadSnapshots(env, repo).size > 0) return true;
  return scanFound(scanRepo(repo, { days: settings.days.main, now, dirs }));
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (err) {
    rm(tmp);
    throw err;
  }
}

export function runBuild(env, { now = new Date(), extraRepos = [] } = {}) {
  const p = paths(env);
  const settings = loadSettings(env);
  const dirs = docDirs(settings);
  const events = readEvents(env, { days: settings.days.main }).map(normalizeEvent);
  const cache = loadCache(env);
  const repos = knownRepos(events, cache);
  for (const repo of extraRepos) repos.add(repo);

  const brainstorming = brainstormRepos(events, now, dirs);
  const scans = [];
  const snapshots = new Map();
  for (const repo of [...repos].sort()) {
    const scan = scanRepo(repo, { days: settings.days.main, now, dirs });
    const snaps = syncSnapshots(env, repo, scan.ledgers, now, scan.in_base);
    if (!scanFound(scan) && snaps.size === 0 && !hasDocsFolder(treesOf(repo, scan), dirs) && !brainstorming.has(repo)) continue;
    scans.push(scan);
    snapshots.set(repo, snaps);
  }

  const state = buildState({ events, scans, snapshots, cache, settings, now });
  writeAtomic(p.state, JSON.stringify(state));
  return state;
}

// A failed fetch keeps the previous items so the last good data stays visible.
const cacheEntry = (result, previous, fallback, now) => result.ok
  ? { at: now.toISOString(), ok: true, error: null, items: result.items }
  : { at: now.toISOString(), ok: false, error: result.error, items: previous?.items ?? fallback };

const MAX_PRS = 500;

// Cached PRs merged with a fetch by number (fetched data wins), newest number first, at most 500.
function mergePrs(previous, fetched) {
  const byNumber = new Map();
  for (const p of Array.isArray(previous) ? previous : []) if (p && Number.isFinite(p.number)) byNumber.set(p.number, p);
  for (const p of fetched) byNumber.set(p.number, p);
  return [...byNumber.values()].sort((a, b) => b.number - a.number).slice(0, MAX_PRS);
}

// Runs `job` under the lock, then rebuilds once more for each queued `build.again` note.
function lockedJob(env, job, rebuild) {
  const again = join(dirname(paths(env).lock), "build.again");
  let state = null;
  const work = () => {
    state = job();
    while (existsSync(again)) {
      rm(again);
      state = rebuild();
    }
  };
  return { work, result: () => state, again };
}

// Refreshes PRs and issues. The slow `gh` and `linear` calls run outside the lock; each result is
// merged into a freshly read cache and built under the lock. Returns null when the lock stayed
// busy for `waitMs` (nothing is saved for that step).
export function runRefresh(env, { repos = [], now = new Date(), run = defaultRun, waitMs = 15_000, sleep } = {}) {
  const settings = loadSettings(env);
  const dirs = docDirs(settings);
  const { lock } = paths(env);
  const events = readEvents(env, { days: settings.days.main }).map(normalizeEvent);
  const candidates = knownRepos(events, loadCache(env));
  const brainstorming = brainstormRepos(events, now, dirs);
  for (const repo of repos) {
    const real = mainRepo(repo);
    if (real) candidates.add(real);
  }
  const targets = new Set([...candidates].filter((repo) => isTracked(env, repo, settings, now, brainstorming, dirs)));
  const extraRepos = [...targets];
  const rebuild = () => runBuild(env, { now: new Date(), extraRepos });
  const step = (merge) => {
    const j = lockedJob(env, () => {
      const cache = loadCache(env);
      merge(cache);
      saveCache(env, cache);
      return runBuild(env, { now, extraRepos });
    }, rebuild);
    return withLockWait(lock, j.work, { waitMs, sleep }) ? j.result() : null;
  };

  const before = loadCache(env);
  const prEntries = {};
  for (const repo of targets) {
    const result = fetchPrs(repo, run, dirs);
    const merged = result.ok ? { ...result, items: mergePrs(before.prs[repo]?.items, result.items) } : result;
    prEntries[repo] = cacheEntry(merged, before.prs[repo], [], now);
  }
  const first = step((cache) => {
    // Repositories that are no longer tracked lose their cache entry.
    for (const key of Object.keys(cache.prs)) if (!targets.has(key)) delete cache.prs[key];
    Object.assign(cache.prs, prEntries);
  });
  if (first === null || !settings.linear) return first;

  // The intermediate build tells which issues the works refer to, and which weak ids wait to be checked.
  // An id Linear reported unknown is not asked again for a day.
  const known = recentlyMissing(loadCache(env).issues, now);
  const ids = [...new Set([...first.works.map((w) => w.issue?.id), ...(first.pending_issue_ids ?? [])])]
    .filter((id) => id && !(id in known));
  const result = fetchIssues(ids, run);
  const entry = cacheEntry(result, loadCache(env).issues, {}, now);
  entry.missing = { ...known };
  if (result.ok) for (const id of result.missing) entry.missing[id] = now.toISOString();
  return step((cache) => { cache.issues = entry; });
}

const MISSING_TTL_MS = 24 * 3600000;

// The cache's unknown ids that were reported less than a day before `now`, with their times.
function recentlyMissing(issues, now) {
  const out = {};
  const missing = issues?.missing;
  if (!missing || typeof missing !== "object" || Array.isArray(missing)) return out;
  for (const [id, at] of Object.entries(missing)) {
    const t = typeof at === "string" ? Date.parse(at) : NaN;
    if (Number.isFinite(t) && now.getTime() - t < MISSING_TTL_MS) out[id] = at;
  }
  return out;
}

// Runs a plain build under the build lock. When the lock is busy, leaves a `build.again` note and
// returns null: the holder rebuilds once more before it lets go. Returns the state otherwise.
export function runLocked(env, job, { rebuild = () => runBuild(env, { now: new Date() }) } = {}) {
  const { lock } = paths(env);
  const j = lockedJob(env, job, rebuild);
  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt++) {
    if (withLock(lock, j.work)) {
      if (!existsSync(j.again)) return j.result();
      continue; // a note arrived just as the lock was released
    }
    writeFileSync(j.again, "");
    if (existsSync(lock)) return null;
  }
  return j.result();
}

// Starts `powertrack build` as a detached background process. Never waits, never throws.
export function spawnBuild(env = process.env) {
  try {
    const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));
    const child = spawn(process.execPath, [cli, "build"], { detached: true, stdio: "ignore", env });
    child.on("error", () => {});
    child.unref();
  } catch { /* a failed spawn must not disturb the hook */ }
}
