// Reduces a Claude Code hook payload to a small event record, or null when it is not relevant.
// Only ids, paths, skill names and PR facts are kept: never prompt text, file contents or tool arguments.
import { ISSUE_ID } from "./parse/spec.mjs";
import { loadSettings } from "./settings.mjs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { LEDGER_ROOTS, docDirs, docRelOf } from "./dirs.mjs";

// Any file under a ledger root counts (briefs and reports as well as progress.md).
const inLedger = (path) => LEDGER_ROOTS.some((root) => path.includes(`/${root}/`));

const SKILL_PREFIXES = ["superpowers:", "herdrpowers:"];
const LINEAR_TOOL = /^mcp__.*linear.*__(save_issue|save_comment|get_issue)$/i;
const PR_URL = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");

// Unique issue ids in order of appearance.
function issueIds(text) {
  return [...new Set(text.match(ISSUE_ID) ?? [])];
}

// Splits shell text into argument tokens, honouring quotes, backslashes and $( ) inside double quotes.
// Stops at the first unquoted control operator or redirection (including a heredoc marker).
function tokenize(text) {
  const tokens = [];
  let cur = null;
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null; else cur += c;
    } else if (quote === '"') {
      if (depth > 0) {
        if (c === "(") depth++; else if (c === ")") depth--;
        cur += c;
      } else if (c === '"') quote = null;
      else if (c === "\\" && i + 1 < text.length) cur += text[++i];
      else if (c === "$" && text[i + 1] === "(") { depth = 1; cur += "$("; i++; }
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c; cur ??= "";
    } else if (c === "\\" && i + 1 < text.length) {
      cur = (cur ?? "") + text[++i];
    } else if (c === " " || c === "\t") {
      if (cur !== null) { tokens.push(cur); cur = null; }
    } else if (";|&<>\n".includes(c)) {
      break;
    } else cur = (cur ?? "") + c;
  }
  if (cur !== null) tokens.push(cur);
  return tokens;
}

// Flags of `gh pr create` that take a value, so that value is never read as a flag itself.
const VALUE_FLAGS = new Set(["assignee", "base", "body", "body-file", "head", "label", "milestone", "project", "reviewer", "repo", "template", "title"]);

// Reads --head and --title from the arguments of the `gh pr create` invocation itself.
function prFlags(command) {
  const at = command.match(/\bgh\s+pr\s+create\b/);
  const out = { head: null, title: "" };
  if (!at) return out;
  const args = tokenize(command.slice(at.index + at[0].length));
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)(?:=([\s\S]*))?$/);
    if (!m || !VALUE_FLAGS.has(m[1])) continue;
    const value = m[2] ?? args[++i] ?? "";
    if (m[1] === "head") out.head = /^[\w./-]{1,200}$/.test(value) ? value : null;
    else if (m[1] === "title") out.title = value;
  }
  return out;
}

// The command without heredoc bodies: their text is file content, not shell.
function stripHeredocs(command) {
  const lines = command.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const ends = [...lines[i].matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g)].map((m) => m[2]);
    for (const end of ends) {
      while (i + 1 < lines.length && lines[i + 1].trim() !== end) i++;
      i++; // the terminator line
    }
  }
  return out.join("\n");
}

const unquote = (word) => word.replace(/^(['"])(.*)\1$/, "$2");

// Files a shell command writes through `>`, `>>` or `tee`, as absolute paths. Relative paths resolve
// against `cwd`, moved by a plain `cd <dir>` earlier in the command. Paths with variables or `~` are
// skipped: their value is unknown here.
function shellWrites(command, cwd) {
  const out = [];
  let dir = isAbsolute(cwd) ? cwd : null;
  const add = (word) => {
    const path = unquote(word);
    if (!path || /[$`~*?]/.test(path) || path.startsWith("/dev/")) return;
    if (isAbsolute(path)) out.push(path);
    else if (dir) out.push(resolvePath(dir, path));
  };
  for (const segment of stripHeredocs(command).split(/&&|\|\||;|\n/)) {
    const cd = segment.match(/^\s*cd\s+("[^"]*"|'[^']*'|\S+)\s*$/);
    if (cd) {
      const target = unquote(cd[1]);
      dir = /[$`~]/.test(target) ? null : isAbsolute(target) ? target : dir && resolvePath(dir, target);
      continue;
    }
    for (const m of segment.matchAll(/(?<![\d&>])>{1,2}(?![&>])\s*("[^"]*"|'[^']*'|[^\s|;&<>()]+)/g)) add(m[1]);
    const tee = segment.match(/(?:^|\|)\s*tee\s+([^|;&<>]*)/);
    if (tee) for (const word of tee[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? []) if (!word.startsWith("-")) add(word);
  }
  return out;
}

// Bash output: tool_response.stdout, or the response itself when it is a string.
function bashOutput(response) {
  if (typeof response === "string") return response;
  return isObject(response) ? str(response.stdout) : "";
}

// Text of any tool_response, for scanning for ids.
function responseText(response) {
  if (typeof response === "string") return response;
  try { return JSON.stringify(response) ?? ""; } catch { return ""; }
}

function reducePreTool(name, input) {
  if (name === "Skill") {
    const skill = str(input.skill);
    const prefix = SKILL_PREFIXES.find((p) => skill.startsWith(p));
    return prefix ? { e: "skill", skill: skill.slice(prefix.length) } : null;
  }
  return null;
}

// Whether a path is a spec, a plan or a ledger file. Settings are read only when needed, and a
// broken file never throws: defaults apply.
function tracked(path, env) {
  if (inLedger(path)) return true;
  let dirs;
  try { dirs = docDirs(loadSettings(env)); } catch { dirs = docDirs({}); }
  return docRelOf(path, dirs) !== null;
}

function reducePostTool(name, input, response, env, cwd) {
  if (name === "Write" || name === "Edit" || name === "Read") {
    const path = str(input.file_path);
    if (!path || !tracked(path, env)) return null;
    return { e: "file", op: name === "Read" ? "read" : "write", path };
  }
  if (name === "Bash") {
    const command = str(input.command);
    if (!command.includes("gh pr create")) {
      // A doc written by the shell (a heredoc, echo or tee) counts like a Write: the last one wins.
      const path = shellWrites(command, cwd).filter((p) => tracked(p, env)).pop();
      return path ? { e: "file", op: "write", path } : null;
    }
    const m = bashOutput(response).match(PR_URL);
    if (!m) return null;
    const { head, title } = prFlags(command);
    return { e: "pr", url: m[0], number: Number(m[1]), head, ids: issueIds(title) };
  }
  const linear = name.match(LINEAR_TOOL);
  if (linear) {
    const tool = linear[1].toLowerCase();
    const create = tool === "save_issue" && !input.id;
    const op = create ? "create" : tool === "get_issue" ? "read" : "update";
    const ids = issueIds(`${str(input.id)} ${str(input.issueId)}`);
    if (create) ids.push(...issueIds(responseText(response)).slice(0, 1));
    return { e: "issue", op, ids: [...new Set(ids)] };
  }
  return null;
}

export function reduceEvent(payload, env, now) {
  if (!isObject(payload)) return null;
  const sessionId = payload.session_id;
  if (typeof sessionId !== "string" || !sessionId) return null;
  const input = isObject(payload.tool_input) ? payload.tool_input : {};
  const name = str(payload.tool_name);

  let body = null;
  switch (payload.hook_event_name) {
    case "SessionStart": body = { e: "start" }; break;
    case "SessionEnd": body = { e: "end" }; break;
    case "Stop": body = { e: "stop" }; break;
    case "UserPromptSubmit": {
      const ids = issueIds(str(payload.prompt));
      body = ids.length ? { e: "prompt", ids } : null;
      break;
    }
    case "PreToolUse": body = reducePreTool(name, input); break;
    case "PostToolUse": body = reducePostTool(name, input, payload.tool_response, env, str(payload.cwd)); break;
  }
  if (!body) return null;
  return {
    t: now.toISOString(), s: sessionId,
    cwd: typeof payload.cwd === "string" ? payload.cwd : null,
    term: env?.HC_TERMINAL_ID || null,
    ...body,
  };
}
