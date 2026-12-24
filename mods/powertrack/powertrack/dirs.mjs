// Where specs and plans live, and where the SDD/PDD ledgers live. Pure: no I/O, no node: imports,
// so a Herdr view can import it too.

export const DEFAULT_DIRS = {
  specs: ["docs/superpowers/specs"],
  plans: ["docs/superpowers/plans"],
};

// Both ledger roots are always recognised, whatever the settings say.
export const LEDGER_ROOTS = [".superpowers/sdd", ".herdrpowers/pdd"];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const byLength = (a, b) => b.length - a.length;

// A list of repo-relative folders: strip "./" and trailing "/", drop empty, absolute, "..", "." and
// empty-segment entries and duplicates. Not a list, or nothing left: a copy of the fallback.
export function normalizeDirs(list, fallback) {
  if (!Array.isArray(list)) return [...fallback];
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    let d = item.trim();
    while (d.startsWith("./")) d = d.slice(2);
    d = d.replace(/\/+$/, "");
    if (!d || d.startsWith("/") || d.split("/").some((seg) => seg === ".." || seg === "." || seg === "")) continue;
    if (!out.includes(d)) out.push(d);
  }
  return out.length ? out : [...fallback];
}

// A folder in both lists counts as a spec folder.
export function docDirs(settings = {}) {
  const specs = normalizeDirs(settings?.specDirs, DEFAULT_DIRS.specs);
  const plans = normalizeDirs(settings?.planDirs, DEFAULT_DIRS.plans).filter((d) => !specs.includes(d));
  return { specs, plans };
}

// "spec" | "plan" | null for a repo-relative path; the file must sit directly in a folder.
export function docKind(rel, dirs) {
  if (typeof rel !== "string") return null;
  const slash = rel.lastIndexOf("/");
  if (slash < 0) return null;
  const file = rel.slice(slash + 1);
  if (file.length <= 3 || !/\.md$/i.test(file)) return null;
  const dir = rel.slice(0, slash);
  if (dirs.specs.includes(dir)) return "spec";
  if (dirs.plans.includes(dir)) return "plan";
  return null;
}

// The "<dir>/<file>.md" tail of an absolute path, the folder starting right after a "/".
export function docRelOf(path, dirs) {
  if (typeof path !== "string") return null;
  const all = [...dirs.specs, ...dirs.plans].sort(byLength);
  for (const dir of all) {
    const m = new RegExp(`(?:^|/)(${escapeRe(dir)}/[^/]+\\.md)$`, "i").exec(path);
    if (m) return m[1];
  }
  return null;
}

// "<name>" of ".../<ledger root>/<name>/progress.md".
export function ledgerFolderOf(path) {
  if (typeof path !== "string") return null;
  const roots = LEDGER_ROOTS.map(escapeRe).join("|");
  const m = new RegExp(`(?:^|/)(?:${roots})/([^/]+)/progress\\.md$`).exec(path);
  return m ? m[1] : null;
}

// First "<dir>/<file>.md" of the given kind in free text (absolute path, backticks, markdown ok);
// returns the repo-relative part.
export function findDocRef(text, dirs, kind) {
  if (typeof text !== "string") return null;
  const list = [...(kind === "spec" ? dirs.specs : dirs.plans)].sort(byLength);
  if (!list.length) return null;
  const alt = list.map(escapeRe).join("|");
  const re = new RegExp(
    `(?:^|[^A-Za-z0-9_.-])((?:${alt})/[^\\s\`'"()<>\\[\\]*/]+\\.md)(?![A-Za-z0-9_])`, "i");
  const m = re.exec(text);
  return m ? m[1] : null;
}

// Every folder, for git pathspecs.
export function docPathspecs(dirs) {
  return [...dirs.specs, ...dirs.plans];
}
