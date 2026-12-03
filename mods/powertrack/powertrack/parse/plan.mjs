// Parses a Superpowers implementation plan: title, spec path, issue and task headings.
import { splitHeading } from "./spec.mjs";

export function parsePlan(text) {
  const { title, issue } = splitHeading(text);
  const spec = text.slice(0, 3000).match(/docs\/superpowers\/specs\/[^\s`'")]+\.md/)?.[0] ?? null;
  const tasks = [];
  for (const m of text.matchAll(/^#{2,3}[ \t]+Task[ \t]+(\d+):[ \t]*(.+?)[ \t]*$/gm)) {
    tasks.push({ n: Number(m[1]), title: m[2] });
  }
  return { title, spec, issue, tasks };
}
