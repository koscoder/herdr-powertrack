// Parses a Superpowers spec: its title, the issue it belongs to, the plans it declares and the docs it links to.

export const ISSUE_ID = /\b[A-Z]{2,}-\d+\b/g;

// First issue id in `text`, or null. Uses match() so the shared global regex's lastIndex is never touched.
export function firstIssueId(text) {
  return text.match(ISSUE_ID)?.[0] ?? null;
}

// Splits "# Title (ABC-1)" into the title and the trailing issue id.
export function splitHeading(text) {
  const h1 = text.match(/^#[ \t]+(.+?)[ \t]*$/m);
  if (!h1) return { title: "", issue: null };
  const tail = h1[1].match(/^(.*?)\s*\(([A-Z]{2,}-\d+)\)$/);
  return tail ? { title: tail[1], issue: tail[2] } : { title: h1[1], issue: null };
}

const MAX_PLANS = 20;

// The number in a `Plans: N` line (N from 1 to MAX_PLANS), or null.
function plansTotal(text) {
  const line = text.match(/^(?:\*\*Plans:\*\*|Plans:)[ \t]*(\d+)\b/m);
  const n = line ? Number(line[1]) : 0;
  return n >= 1 && n <= MAX_PLANS ? n : null;
}

// Titles of the top-level numbered items under `## Delivery`: the bold text an item starts with,
// else its first line up to the first period or colon.
function deliveryTitles(text) {
  const start = text.match(/^##[ \t]+Delivery\b.*$/m);
  if (!start) return [];
  const rest = text.slice(start.index + start[0].length);
  const end = rest.search(/^##[ \t]/m);
  const section = end === -1 ? rest : rest.slice(0, end);
  return [...section.matchAll(/^\d+\.[ \t]+(.+)$/gm)].map(([, item]) => {
    const bold = item.match(/^\*\*(.+?)\*\*/);
    const raw = bold ? bold[1] : item.split(/\.(?:\s|$)|:/)[0];
    return raw.replace(/[*`_]/g, "").replace(/[\s.:;,]+$/, "").trim();
  });
}

// Targets of relative Markdown links to .md files, in order, without anchors or repeats: the files a
// spec leans on, such as a companion copy document kept next to it.
function mdRefs(text) {
  const out = [];
  for (const [, target] of text.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
    const path = target.split("#")[0];
    if (!/\.md$/i.test(path) || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) continue;
    if (!out.includes(path)) out.push(path);
  }
  return out;
}

export function parseSpec(text) {
  const heading = splitHeading(text);
  const line = heading.issue ? null : text.match(/^(?:\*\*Linear:\*\*|Linear:).*$/m);
  const issue = heading.issue ?? (line ? firstIssueId(line[0]) : null);
  const plans_total = plansTotal(text);
  const titles = plans_total === null ? [] : deliveryTitles(text);
  return { title: heading.title, issue, plans_total, plan_titles: titles.length === plans_total ? titles : [], refs: mdRefs(text) };
}
