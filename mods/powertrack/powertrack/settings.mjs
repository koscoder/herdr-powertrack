import { readFileSync } from "node:fs";
import { paths } from "./paths.mjs";
import { DEFAULT_DIRS, normalizeDirs } from "./dirs.mjs";

function defaults() {
  return { linear: true, days: { main: 30, active: 14, recent: 7 }, quietHours: 24,
    specDirs: [...DEFAULT_DIRS.specs], planDirs: [...DEFAULT_DIRS.plans] };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Defaults overridden per key by settings.json; a missing or broken file gives defaults.
export function loadSettings(env = process.env) {
  const result = defaults();
  let user;
  try {
    user = JSON.parse(readFileSync(paths(env).settings, "utf8"));
  } catch {
    return result;
  }
  if (!isObject(user)) return result;
  if (typeof user.linear === "boolean") result.linear = user.linear;
  if (typeof user.quietHours === "number") result.quietHours = user.quietHours;
  result.specDirs = normalizeDirs(user.specDirs, DEFAULT_DIRS.specs);
  result.planDirs = normalizeDirs(user.planDirs, DEFAULT_DIRS.plans);
  if (isObject(user.days)) {
    for (const key of Object.keys(result.days)) {
      if (typeof user.days[key] === "number") result.days[key] = user.days[key];
    }
  }
  return result;
}
