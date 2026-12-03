// Per-session event log: one JSON line per record in events/<session>.jsonl.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { paths } from "./paths.mjs";

const safeName = (sessionId) => String(sessionId).replace(/[^A-Za-z0-9_-]/g, "");

export function appendEvent(env, record) {
  const name = safeName(record.s);
  if (!name) return;
  const { events } = paths(env);
  mkdirSync(events, { recursive: true });
  appendFileSync(join(events, `${name}.jsonl`), JSON.stringify(record) + "\n");
}

// Every record of every session, ascending by `t`. Unreadable lines and files are skipped, and so are
// files last written more than `days` days ago (when given); old files stay on disk.
export function readEvents(env, { days } = {}) {
  const { events } = paths(env);
  let files;
  try { files = readdirSync(events).filter((f) => f.endsWith(".jsonl")); } catch { return []; }
  const oldest = Number.isFinite(days) ? Date.now() - days * 86400000 : -Infinity;
  const out = [];
  for (const file of files) {
    let text;
    try {
      if (statSync(join(events, file)).mtimeMs < oldest) continue;
      text = readFileSync(join(events, file), "utf8");
    } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const rec = JSON.parse(line);
        if (rec && typeof rec === "object" && typeof rec.t === "string") out.push(rec);
      } catch { /* skip broken line */ }
    }
  }
  return out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
}
