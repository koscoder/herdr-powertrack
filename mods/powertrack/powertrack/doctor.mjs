// `powertrack doctor`: one line per check, never throws.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { paths } from "./paths.mjs";
import { readEvents } from "./events.mjs";
import { loadCache } from "./remote.mjs";
import { loadSettings } from "./settings.mjs";
import { CONVENTIONS_START, claudeMdPath } from "./install.mjs";

const MARK = "powertrack/cli.mjs";
const EVENTS = ["SessionStart", "SessionEnd", "Stop", "UserPromptSubmit", "PreToolUse", "PostToolUse"];

export function claudeSettingsPath(env = process.env) {
  return env.POWERTRACK_CLAUDE_SETTINGS || join(env.HOME || homedir(), ".claude", "settings.json");
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

// The Node and cli.mjs paths a hook command recorded (`n="…"; f="…"`, see hookCommand); null when
// the command does not have that shape.
function hookPaths(command) {
  const node = command.match(/\bn="([^"]*)"/)?.[1];
  const file = command.match(/\bf="([^"]*)"/)?.[1];
  return node && file ? { node, file } : null;
}

const works = (command) => {
  const p = hookPaths(command);
  return Boolean(p) && existsSync(p.node) && existsSync(p.file);
};

// installed: events with an own hook entry whose recorded Node and cli.mjs both exist.
// broken: own hook entries whose recorded paths do not both exist (they silently do nothing).
function hookCounts(settingsPath) {
  const hooks = readJson(settingsPath)?.hooks;
  if (!hooks || typeof hooks !== "object") return { installed: 0, broken: 0 };
  let installed = 0, broken = 0;
  for (const event of EVENTS) {
    const own = (Array.isArray(hooks[event]) ? hooks[event] : [])
      .flatMap((g) => (Array.isArray(g?.hooks) ? g.hooks : []))
      .filter((h) => typeof h?.command === "string" && h.command.includes(MARK))
      .map((h) => h.command);
    if (own.some(works)) installed++;
    broken += own.filter((c) => !works(c)).length;
  }
  return { installed, broken };
}

const PLACEHOLDER = /(?<![A-Za-z])(?:YYYY|MM|DD)(?![A-Za-z])|<[^>]*>|\{[^}]*\}|\[[^\]]*\]|\*/;

// The folder a herdrpowers path pattern points at: { dir }, or { skip, pattern } when it cannot be tracked.
function patternFolder(pattern) {
  if (!pattern) return null;
  const dir = pattern.includes("/") ? pattern.slice(0, pattern.lastIndexOf("/")).replace(/^\.\//, "") : "";
  if (dir.startsWith("/") || dir.split("/").includes("..")) return { skip: "the folder is absolute or outside the repo", pattern };
  if (PLACEHOLDER.test(dir)) return { skip: "the folder has a placeholder", pattern };
  if (dir.split("/").filter(Boolean).length < 2) return { skip: "the folder is only one level deep", pattern };
  return { dir };
}

// The spec and plan folders in the `## Herdrpowers Configuration` section of a CLAUDE.md or AGENTS.md; null without it.
export function herdrpowersFolders(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+Herdrpowers Configuration\s*$/.test(l));
  if (start < 0) return null;
  const value = {};
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    const m = line.match(/^\s*[-*]\s+`?(DESIGN_DOC_PATH_PATTERN|PLAN_PATH_PATTERN)`?\s*:\s*`?([^`]*?)`?\s*$/);
    if (m) value[m[1]] = m[2];
  }
  return { specs: patternFolder(value.DESIGN_DOC_PATH_PATTERN), plans: patternFolder(value.PLAN_PATH_PATTERN) };
}

// Warnings about doc folders. dirs: the normalised specDirs/planDirs lists ({ specs, plans }).
export function folderLines(repos, dirs, readFile) {
  const out = [];
  const specs = dirs?.specs ?? [], plans = dirs?.plans ?? [];
  for (const d of specs) if (plans.includes(d)) out.push(`folders: ${d} is in both specDirs and planDirs; it counts as a spec folder, remove it from planDirs`);
  for (const d of new Set([...specs, ...plans])) {
    if (d.split("/").length < 2) out.push(`folders: ${d} is only one level deep; it is not a doc folder PowerTrack tracks, use a deeper folder`);
  }
  for (const repo of repos) {
    let found = null;
    for (const name of ["CLAUDE.md", "AGENTS.md"]) {
      try { found = herdrpowersFolders(readFile(join(repo, name))); } catch { found = null; }
      if (found) break;
    }
    if (!found) continue;
    for (const kind of ["specs", "plans"]) {
      const f = found[kind];
      if (!f) continue;
      const isSpec = kind === "specs";
      if (f.skip) { out.push(`folders: ${repo}: ${f.pattern} is not tracked: ${f.skip}`); continue; }
      const otherName = isSpec ? "planDirs" : "specDirs", ownName = isSpec ? "specDirs" : "planDirs";
      const inOwn = isSpec ? specs.includes(f.dir) : plans.includes(f.dir) && !specs.includes(f.dir);
      if (inOwn) continue;
      if (isSpec ? plans.includes(f.dir) : specs.includes(f.dir)) {
        out.push(`folders: ${repo}: ${f.dir} is a ${isSpec ? "spec" : "plan"} folder but is tracked as a ${isSpec ? "plan" : "spec"} folder (in ${otherName}); move it to ${ownName}${isSpec ? "" : " only"}`);
      } else out.push(`folders: ${repo}: ${f.dir} is not tracked; add it to ${ownName} in settings.json`);
    }
  }
  return out;
}

function gitRoot(cwd) {
  try { return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}

function folderWarnings(env, cwd) {
  const state = readJson(paths(env).state);
  const repos = builtRepos(state);
  const root = gitRoot(cwd);
  if (root && !repos.includes(root)) repos.push(root);
  const s = loadSettings(env);
  if (!repos.length) return ["folders: no repository known yet; run doctor from inside a repository to check its herdrpowers folders"];
  return folderLines(repos, { specs: s.specDirs, plans: s.planDirs }, (f) => readFileSync(f, "utf8"));
}

function builtRepos(state) {
  const list = state && typeof state === "object" && Array.isArray(state.repos) ? state.repos : [];
  return list.map((r) => r?.path).filter((p) => typeof p === "string");
}

// The machine-readable twin of `doctorLines`: the same checks, no network (last fetch results come from the cache).
export function doctorJson(env = process.env, cwd = process.cwd()) {
  const p = paths(env);
  const settingsPath = claudeSettingsPath(env);
  const events = readEvents(env);
  let sessions = 0;
  try { sessions = readdirSync(p.events).filter((f) => f.endsWith(".jsonl")).length; } catch { /* no events yet */ }
  const state = readJson(p.state);
  const builtState = state && typeof state === "object" && !Array.isArray(state);
  const cache = loadCache(env);
  const prEntries = Object.values(cache.prs);
  const prFailed = prEntries.find((e) => e && e.ok === false);
  const linearOff = !loadSettings(env).linear;
  const linearFetched = Boolean(cache.issues?.at);
  let conventions = false;
  try { conventions = readFileSync(claudeMdPath(env), "utf8").includes(CONVENTIONS_START); } catch { /* no file */ }
  return {
    data_dir: p.root,
    node: { version: process.version, ok: Number(process.versions.node.split(".")[0]) >= 20 },
    hooks: { ...hookCounts(settingsPath), total: EVENTS.length, path: settingsPath },
    conventions,
    events: { sessions, last_at: events.length ? events[events.length - 1].t : null },
    state: builtState ? { built_at: state.built_at ?? null, works: Array.isArray(state.works) ? state.works.length : 0 } : null,
    repos: builtState && Array.isArray(state.repos) ? state.repos.map((r) => r?.path ?? r?.name ?? "?") : [],
    folders: folderWarnings(env, cwd),
    gh: prEntries.length === 0
      ? { ok: false, error: "not fetched yet" }
      : prFailed ? { ok: false, error: prFailed.error ?? "error" } : { ok: true, error: null },
    linear: linearOff
      ? { ok: false, error: null, off: true }
      : !linearFetched ? { ok: false, error: "not fetched yet", off: false }
        : cache.issues.ok ? { ok: true, error: null, off: false } : { ok: false, error: cache.issues.error ?? "error", off: false },
  };
}

export function doctorLines(env = process.env, cwd = process.cwd()) {
  const p = paths(env);
  const lines = [];
  lines.push(`data folder: ${p.root}${existsSync(p.root) ? "" : " (does not exist yet)"}`);

  const settingsPath = claudeSettingsPath(env);
  const { installed, broken } = hookCounts(settingsPath);
  lines.push(`hooks: ${installed} of ${EVENTS.length} events installed in ${settingsPath}`);
  if (broken > 0) {
    lines.push(`hooks: ${broken} hook ${broken === 1 ? "entry points" : "entries point"} at a Node.js or a file that no longer exists; run install again`);
  }

  const events = readEvents(env);
  let sessions = 0;
  try { sessions = readdirSync(p.events).filter((f) => f.endsWith(".jsonl")).length; } catch { /* no events yet */ }
  const last = events.length ? events[events.length - 1].t : "never";
  lines.push(`events: ${sessions} sessions, last event ${last}`);

  const state = readJson(p.state);
  if (state && typeof state === "object") {
    const works = Array.isArray(state.works) ? state.works.length : 0;
    lines.push(`state: built ${state.built_at ?? "at an unknown time"}, ${works} works`);
    const repos = Array.isArray(state.repos) ? state.repos : [];
    lines.push(`repositories: ${repos.length ? repos.map((r) => r?.path ?? r?.name ?? "?").join(", ") : "none found"}`);
  } else {
    lines.push("state: not built yet");
    lines.push("repositories: none found");
  }

  const cache = loadCache(env);
  const prEntries = Object.values(cache.prs);
  const prErrors = prEntries.filter((e) => e && e.ok === false).map((e) => e.error);
  lines.push(`gh: ${prEntries.length === 0 ? "not fetched yet" : prErrors.length ? prErrors[0] ?? "error" : "ok"}`);
  if (!loadSettings(env).linear) lines.push("linear: off");
  else if (!cache.issues?.at) lines.push("linear: not fetched yet");
  else lines.push(`linear: ${cache.issues.ok ? "ok" : cache.issues.error ?? "error"}`);
  lines.push(...folderWarnings(env, cwd));
  return lines;
}
