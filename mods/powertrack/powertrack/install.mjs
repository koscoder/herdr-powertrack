// Adds and removes powertrack's entries in Claude Code's settings.json hooks.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MARK = "powertrack/cli.mjs";
// Only Linear's MCP tools: Node is not started after every call of every other MCP server.
const TOOL_MATCHER = "Write|Edit|Read|Bash|mcp__.*[Ll]inear.*";
const HOOKS = [
  ["SessionStart"],
  ["SessionEnd"],
  ["Stop"],
  ["UserPromptSubmit"],
  ["PreToolUse", "Skill"],
  ["PostToolUse", TOOL_MATCHER],
];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isOwn = (h) => isObject(h) && typeof h.command === "string" && h.command.includes(MARK);
const groupHooks = (g) => (isObject(g) && Array.isArray(g.hooks) ? g.hooks : []);

// The paths sit inside double quotes inside a single-quoted sh script.
function assertQuotable(label, value) {
  if (/['"\\$`]/.test(value)) {
    throw new Error(`cannot install hooks: the ${label} path contains a quote, backslash, $ or backtick character: ${value}`);
  }
}

// A missing script or Node, or a crashing one, makes the command exit 0 silently with no output, so
// the hook never disturbs a session.
export function hookCommand(binPath, nodePath = process.execPath) {
  assertQuotable("cli.mjs", binPath);
  assertQuotable("node", nodePath);
  return `sh -c 'n="${nodePath}"; f="${binPath}"; [ -x "$n" ] && [ -f "$f" ] && "$n" "$f" hook >/dev/null 2>&1; exit 0'`;
}

function ownGroup(command, matcher) {
  const group = matcher ? { matcher } : {};
  group.hooks = [{ type: "command", command, timeout: 5 }];
  return group;
}

function readSettings(settingsPath) {
  let text;
  try {
    text = readFileSync(settingsPath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`cannot read ${settingsPath}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${settingsPath} is not valid JSON, leaving it alone: ${err.message}`);
  }
  if (!isObject(parsed)) throw new Error(`${settingsPath} is not a JSON object, leaving it alone`);
  return parsed;
}

const stamp = (d) => d.toISOString().replace(/\.\d+Z$/, "").replace(/[-:]/g, "").replace("T", "-");

function writeAtomic(file, text, mode) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, text, mode === undefined ? {} : { mode });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

// Writes through a symlink to the real file, keeps its mode, and backs it up next to it.
function save(settingsPath, settings, hadFile) {
  let target = settingsPath;
  let backup = null;
  let mode;
  if (hadFile) {
    target = realpathSync(settingsPath);
    mode = statSync(target).mode & 0o777;
    const base = `${target}.powertrack-${stamp(new Date())}`;
    backup = `${base}.bak`;
    for (let i = 1; existsSync(backup); i++) backup = `${base}-${i}.bak`;
    copyFileSync(target, backup);
  } else {
    mkdirSync(dirname(settingsPath), { recursive: true });
  }
  writeAtomic(target, JSON.stringify(settings, null, 2) + "\n", mode);
  if (mode !== undefined) chmodSync(target, mode);
  return backup;
}

export function installHooks(settingsPath, binPath, nodePath = process.execPath) {
  const command = hookCommand(binPath, nodePath);
  const settings = readSettings(settingsPath);
  const next = settings ?? {};
  if (next.hooks !== undefined && !isObject(next.hooks)) throw new Error(`${settingsPath}: "hooks" is not an object, leaving it alone`);
  let changed = false;
  for (const [event, matcher] of HOOKS) {
    next.hooks ??= {};
    if (next.hooks[event] !== undefined && !Array.isArray(next.hooks[event])) {
      throw new Error(`${settingsPath}: hooks.${event} is not an array, leaving it alone`);
    }
    const groups = (next.hooks[event] ??= []);
    const wanted = ownGroup(command, matcher);
    const at = groups.findIndex((g) => groupHooks(g).some(isOwn));
    if (at === -1) {
      groups.push(wanted);
      changed = true;
      continue;
    }
    // Touch only the own hook; foreign hooks and other keys of the group stay as they are.
    const before = JSON.stringify(groups[at]);
    const group = groups[at];
    const own = group.hooks.findIndex(isOwn);
    group.hooks[own] = { ...group.hooks[own], type: "command", command, timeout: 5 };
    if (group.hooks.every(isOwn)) {
      if (matcher) group.matcher = matcher;
      else delete group.matcher;
    }
    if (JSON.stringify(group) !== before) changed = true;
  }
  if (!changed) return { changed: false, backup: null };
  return { changed: true, backup: save(settingsPath, next, settings !== null) };
}

export function uninstallHooks(settingsPath) {
  const settings = readSettings(settingsPath);
  if (!settings || !isObject(settings.hooks)) return { changed: false };
  let changed = false;
  for (const event of Object.keys(settings.hooks)) {
    const groups = settings.hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept = [];
    for (const g of groups) {
      if (!groupHooks(g).some(isOwn)) {
        kept.push(g);
        continue;
      }
      changed = true;
      const rest = g.hooks.filter((h) => !isOwn(h));
      if (rest.length > 0) kept.push({ ...g, hooks: rest });
    }
    if (kept.length > 0) settings.hooks[event] = kept;
    else if (groups.length > 0) delete settings.hooks[event];
  }
  if (!changed) return { changed: false };
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  save(settingsPath, settings, true);
  return { changed: true };
}

// ---- the conventions block in CLAUDE.md ----

export const CONVENTIONS_START = "<!-- powertrack:conventions:start -->";
const CONVENTIONS_END = "<!-- powertrack:conventions:end -->";
const CONVENTIONS_BLOCK = `${CONVENTIONS_START}
## Superpowers tracker conventions

- Put the path of the plan file a pull request implements in the pull request description.
- If the work has a Linear issue: add a line \`Linear: <ISSUE-ID>\` right under the spec's title, and put the issue ID in the pull request title.
- If the spec will be delivered as several plans: add a line \`Plans: <N>\` right under the spec's title, and list the plans as a numbered list under a \`## Delivery\` heading.
${CONVENTIONS_END}
`;

export function claudeMdPath(env = process.env) {
  return env.POWERTRACK_CLAUDE_MD || join(env.HOME || homedir(), ".claude", "CLAUDE.md");
}

const countOf = (text, needle) => text.split(needle).length - 1;

// Position of the block (markers included, plus the line break after the end marker), or null when
// there is no marker at all. Refuses a damaged block: a lone or repeated marker, or an end before the start.
function findBlock(text, file) {
  const starts = countOf(text, CONVENTIONS_START);
  const ends = countOf(text, CONVENTIONS_END);
  if (starts === 0 && ends === 0) return null;
  const start = text.indexOf(CONVENTIONS_START);
  const endMark = text.indexOf(CONVENTIONS_END);
  if (starts !== 1 || ends !== 1 || endMark < start) {
    throw new Error(`${file} has a damaged powertrack block, leaving it alone: remove the stray powertrack:conventions marker lines by hand`);
  }
  let end = endMark + CONVENTIONS_END.length;
  if (text[end] === "\n") end++;
  return { start, end };
}

// Backs the file up, then writes through a symlink with the file's mode. Same helper as the hooks use.
function saveText(file, text, hadFile) {
  let target = file;
  let backup = null;
  let mode;
  if (hadFile) {
    target = realpathSync(file);
    mode = statSync(target).mode & 0o777;
    const base = `${target}.powertrack-${stamp(new Date())}`;
    backup = `${base}.bak`;
    for (let i = 1; existsSync(backup); i++) backup = `${base}-${i}.bak`;
    copyFileSync(target, backup);
  } else {
    mkdirSync(dirname(file), { recursive: true });
  }
  writeAtomic(target, text, mode);
  if (mode !== undefined) chmodSync(target, mode);
  return backup;
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

export function installConventions(claudeMdFile) {
  const text = readText(claudeMdFile);
  let next;
  if (text === null || text.trim() === "") next = CONVENTIONS_BLOCK;
  else {
    const at = findBlock(text, claudeMdFile);
    if (at) next = text.slice(0, at.start) + CONVENTIONS_BLOCK + text.slice(at.end);
    else next = `${text}${text.endsWith("\n") ? "" : "\n"}\n${CONVENTIONS_BLOCK}`;
  }
  if (next === text) return { changed: false, backup: null };
  return { changed: true, backup: saveText(claudeMdFile, next, text !== null) };
}

export function uninstallConventions(claudeMdFile) {
  const text = readText(claudeMdFile);
  const at = text === null ? null : findBlock(text, claudeMdFile);
  if (!at) return { changed: false };
  let start = at.start;
  if (text.slice(0, start).endsWith("\n\n")) start--; // the blank line that install put before the block
  saveText(claudeMdFile, text.slice(0, start) + text.slice(at.end), true);
  return { changed: true };
}
