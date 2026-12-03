import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";

// Safe file name for a plan: first 16 hex chars of sha1(repo + "\n" + planRel).
export function planKey(repo, planRel) {
  return createHash("sha1").update(`${repo}\n${planRel}`).digest("hex").slice(0, 16);
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

function loadRepoSnapshots(dir, repo) {
  const out = new Map();
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const snap = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (snap && snap.repo === repo && typeof snap.plan === "string") {
        snap.first_seen_at ??= snap.seen_at ?? null;
        out.set(snap.plan, snap);
      }
    } catch {
      // unreadable or corrupt snapshot: skip it
    }
  }
  return out;
}

// This repo's stored snapshots keyed by plan path, read only.
export function loadSnapshots(env, repo) {
  return loadRepoSnapshots(paths(env).plans, repo);
}

function isBetter(a, b) {
  const ta = Date.parse(a.mtime) || 0;
  const tb = Date.parse(b.mtime) || 0;
  if (ta !== tb) return ta > tb;
  return Object.keys(a.tasks ?? {}).length > Object.keys(b.tasks ?? {}).length;
}

// Keeps a snapshot of every ledger seen in `repo`. A ledger that is no longer
// present keeps its snapshot with gone_at set to the first sync that missed it.
// A gone ledger whose tree was at a commit that `inBase` finds in the base ref gets merged_at: the
// plan was merged, with or without a pull request. The time is that of the first sync to see it.
// Returns this repo's snapshots keyed by plan path (repo-relative).
export function syncSnapshots(env, repo, ledgers, now, inBase = () => false) {
  const dir = paths(env).plans;
  mkdirSync(dir, { recursive: true });
  const snaps = loadRepoSnapshots(dir, repo);
  const iso = now.toISOString();
  const present = new Set();

  // Several ledgers may share a plan path (main checkout plus worktrees):
  // keep the newest mtime, ties go to the one with more task entries.
  const chosen = new Map();
  for (const l of ledgers) {
    if (!l.plan) continue;
    const cur = chosen.get(l.plan);
    if (!cur || isBetter(l, cur)) chosen.set(l.plan, l);
  }

  for (const [plan, l] of chosen) {
    present.add(plan);
    const old = snaps.get(plan);
    const keep = (field) => (l[field] ?? old?.[field] ?? null);
    const snap = {
      repo,
      plan,
      spec: keep("spec"),
      issue: keep("issue"),
      worktree: keep("worktree"),
      branch: keep("branch"),
      head: keep("head"),
      tasks: { ...(old?.tasks ?? {}), ...(l.tasks ?? {}) },
      mtime: l.mtime,
      first_seen_at: old ? (old.first_seen_at ?? old.seen_at ?? iso) : iso,
      seen_at: iso,
      gone_at: null,
      merged_at: null,
    };
    snaps.set(plan, snap);
    writeAtomic(join(dir, `${planKey(repo, plan)}.json`), JSON.stringify(snap));
  }

  for (const [plan, snap] of snaps) {
    if (present.has(plan)) continue;
    const gone = snap.gone_at ?? iso;
    const merged = snap.merged_at ?? (snap.head && inBase(snap.head) ? iso : null);
    if (gone === snap.gone_at && merged === (snap.merged_at ?? null)) continue;
    Object.assign(snap, { gone_at: gone, merged_at: merged });
    writeAtomic(join(dir, `${planKey(repo, plan)}.json`), JSON.stringify(snap));
  }

  return snaps;
}
