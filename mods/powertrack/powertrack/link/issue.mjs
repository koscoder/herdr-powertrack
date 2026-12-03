// Choosing the Linear issue of a work from candidate ids. Pure: no I/O.

// Sources from the most to the least reliable. The first four are strong links.
const SOURCES = ["ledger", "spec", "plan", "session", "pr", "tab"];
const STRONG = new Set(["ledger", "spec", "plan", "session"]);

// The candidate from the most reliable source; within one source, the first listed.
export function pickIssue(candidates) {
  let best = null;
  for (const c of candidates) {
    const rank = SOURCES.indexOf(c.source);
    if (rank < 0 || !c.id) continue;
    if (!best || rank < best.rank) best = { rank, id: c.id, source: c.source };
  }
  return best ? { id: best.id, source: best.source, strong: STRONG.has(best.source) } : null;
}

// The work's issue: the picked id with its title, status and type from the cache (null when not fetched).
export function issueView(picked, cachedIssues) {
  if (!picked) return null;
  const found = cachedIssues?.[picked.id];
  return {
    id: picked.id,
    title: found?.title ?? null,
    status: found?.status ?? null,
    type: found?.type || null,
    url: found?.url ?? null,
    source: picked.source,
    strong: picked.strong,
  };
}
