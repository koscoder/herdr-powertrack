import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "./paths.mjs";
import { ISSUE_ID } from "./parse/spec.mjs";
import { DEFAULT_DIRS, docPathspecs } from "./dirs.mjs";

const TIMEOUT_MS = 20_000;
const STRICT_ID = /^[A-Z]{2,}-\d+$/;

export function defaultRun(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: TIMEOUT_MS, cwd: opts.cwd, maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return { code: r.error.code === "ENOENT" ? 127 : 1, stdout: "", stderr: String(r.error.message || "") };
  return { code: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
}

function failure(tool, r) {
  if (r.code === 127) return { ok: false, error: `${tool} is not installed` };
  const line = String(r.stderr || "").split("\n").map((s) => s.trim()).find(Boolean);
  return { ok: false, error: line ? line.slice(0, 200) : `${tool} failed` };
}

const unique = (list) => [...new Set(list)];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Every "<folder>/<file>.md" mention of a spec or plan folder in free text.
function docPaths(text, dirs) {
  const alt = docPathspecs(dirs).sort((a, b) => b.length - a.length).map(escapeRe).join("|");
  return text.match(new RegExp(`(?:${alt})/[^\\s\`'")\\]]+\\.md`, "g")) || [];
}

export function fetchPrs(repo, run = defaultRun, dirs = DEFAULT_DIRS) {
  const fields = "number,title,state,url,headRefName,baseRefName,createdAt,mergedAt,body";
  const r = run("gh", ["pr", "list", "--state", "all", "--limit", "100", "--json", fields], { cwd: repo });
  // A repository with no git remote simply has no pull requests.
  if (r.code !== 0 && /no git remotes found/i.test(String(r.stderr || ""))) return { ok: true, items: [] };
  if (r.code !== 0) return failure("gh", r);
  let list;
  try {
    list = JSON.parse(r.stdout);
    if (!Array.isArray(list)) throw new Error("not a list");
  } catch {
    return { ok: false, error: "gh returned invalid JSON" };
  }
  const str = (v) => (typeof v === "string" ? v : "");
  const items = list
    .filter((p) => p && typeof p === "object" && Number.isFinite(p.number))
    .map((p) => {
      const title = str(p.title);
      const body = str(p.body);
      return {
        number: p.number,
        title,
        state: str(p.state).toLowerCase(),
        url: str(p.url),
        head: str(p.headRefName),
        base: str(p.baseRefName),
        created_at: str(p.createdAt),
        merged_at: typeof p.mergedAt === "string" && p.mergedAt ? p.mergedAt : null,
        ids: unique([...title.matchAll(ISSUE_ID), ...body.matchAll(ISSUE_ID)].map((m) => m[0])),
        paths: unique(docPaths(body, dirs)),
      };
    });
  return { ok: true, items };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const ALIAS = /^i(\d+)$/;
const MAX_SINGLE_QUERIES = 30;

function issueNode(n, id) {
  const str = (v) => (typeof v === "string" ? v : "");
  const state = isObject(n.state) ? n.state : {};
  return { id: str(n.identifier) || id, title: str(n.title), status: str(state.name), type: str(state.type), url: str(n.url) };
}

// One aliased query for `ids`. Gives { ok: true, items, missing }, where `missing` lists the ids whose
// alias carries an error (Linear's "Entity not found"), or { ok: false, error }.
function queryIssues(ids, run) {
  const fields = "identifier title url state { name type }";
  const query = `{ ${ids.map((id, i) => `i${i}: issue(id: "${id}") { ${fields} }`).join(" ")} }`;
  const r = run("linear", ["api", "--no-input", query], {});
  // `linear api` exits non-zero on GraphQL errors but still prints the JSON answer on stdout.
  let body = null;
  try {
    body = JSON.parse(r.stdout);
  } catch { /* handled below */ }
  if (!isObject(body)) return r.code !== 0 ? failure("linear", r) : { ok: false, error: "linear returned invalid JSON" };
  const errors = Array.isArray(body.errors) ? body.errors : [];
  const missing = new Set();
  for (const e of errors) {
    const m = String(isObject(e) && Array.isArray(e.path) ? e.path[0] : "").match(ALIAS);
    if (m && Number(m[1]) < ids.length) missing.add(ids[Number(m[1])]);
  }
  const data = isObject(body.data) ? body.data : null;
  const hasData = data !== null && Object.keys(data).length > 0;
  if (!hasData && missing.size === 0) {
    const msg = isObject(errors[0]) ? errors[0].message : null;
    const text = typeof msg === "string" ? msg.trim().slice(0, 200) : "";
    if (text) return { ok: false, error: text };
    if (r.code !== 0) return failure("linear", r);
    if (Array.isArray(body.errors)) return { ok: false, error: "linear failed" };
    if (!data) return { ok: false, error: "linear returned invalid JSON" };
  }
  const items = {};
  ids.forEach((id, i) => {
    const n = data?.[`i${i}`];
    if (isObject(n) && !missing.has(id)) items[id] = issueNode(n, id);
  });
  return { ok: true, items, missing: [...missing] };
}

// Issues by id. Unknown ids do not fail the fetch: they are dropped and the rest is asked again once;
// if that fails too, each id is asked alone (at most 30). Gives { ok: true, items, missing }, or
// { ok: false, error } when nothing could be fetched for a reason other than unknown ids.
export function fetchIssues(ids, run = defaultRun) {
  const valid = unique(ids.filter((id) => typeof id === "string" && STRICT_ID.test(id)));
  if (valid.length === 0) return { ok: true, items: {}, missing: [] };
  const first = queryIssues(valid, run);
  if (!first.ok) return first;
  const missing = new Set(first.missing);
  const rest = valid.filter((id) => !missing.has(id));
  if (missing.size === 0 || rest.every((id) => id in first.items)) return { ok: true, items: first.items, missing: [...missing] };

  const second = queryIssues(rest, run);
  if (second.ok && second.missing.length === 0) return { ok: true, items: second.items, missing: [...missing] };

  const items = {};
  let fetched = false;
  let error = null;
  for (const id of rest.slice(0, MAX_SINGLE_QUERIES)) {
    const one = queryIssues([id], run);
    if (!one.ok) {
      error ??= one.error;
      continue;
    }
    fetched = true;
    Object.assign(items, one.items);
    for (const m of one.missing) missing.add(m);
  }
  if (!fetched) return { ok: false, error: error ?? "linear failed" };
  return { ok: true, items, missing: [...missing] };
}

const emptyCache = () => ({ prs: {}, issues: { at: null, ok: false, error: null, items: {} } });

export function loadCache(env = process.env) {
  try {
    const c = JSON.parse(readFileSync(paths(env).cache, "utf8"));
    if (!c || typeof c !== "object" || Array.isArray(c)) return emptyCache();
    const base = emptyCache();
    return {
      prs: c.prs && typeof c.prs === "object" && !Array.isArray(c.prs) ? c.prs : base.prs,
      issues: c.issues && typeof c.issues === "object" && !Array.isArray(c.issues) ? c.issues : base.issues,
    };
  } catch {
    return emptyCache();
  }
}

export function saveCache(env, cache) {
  const file = paths(env).cache;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache));
  renameSync(tmp, file);
}
