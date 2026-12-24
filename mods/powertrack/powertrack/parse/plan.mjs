// Parses a Superpowers implementation plan: title, spec path, issue and task headings.
import { splitHeading } from "./spec.mjs";
import { DEFAULT_DIRS, findDocRef } from "../dirs.mjs";

export function parsePlan(text, dirs = DEFAULT_DIRS) {
  const { title, issue } = splitHeading(text);
  const spec = findDocRef(text.slice(0, 3000), dirs, "spec");
  const tasks = [];
  for (const m of text.matchAll(/^#{2,3}[ \t]+Task[ \t]+(\d+):[ \t]*(.+?)[ \t]*$/gm)) {
    tasks.push({ n: Number(m[1]), title: m[2] });
  }
  return { title, spec, issue, tasks };
}
