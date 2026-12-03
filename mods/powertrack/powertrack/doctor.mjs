// `powertrack doctor`: one line per check, never throws.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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

// The machine-readable twin of `doctorLines`: the same checks, no network (last fetch results come from the cache).
export function doctorJson(env = process.env) {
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
    gh: prEntries.length === 0
      ? { ok: false, error: "not fetched yet" }
      : prFailed ? { ok: false, error: prFailed.error ?? "error" } : { ok: true, error: null },
    linear: linearOff
      ? { ok: false, error: null, off: true }
      : !linearFetched ? { ok: false, error: "not fetched yet", off: false }
        : cache.issues.ok ? { ok: true, error: null, off: false } : { ok: false, error: cache.issues.error ?? "error", off: false },
  };
}

export function doctorLines(env = process.env) {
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
  return lines;
}
