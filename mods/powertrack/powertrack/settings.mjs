import { readFileSync } from "node:fs";
import { paths } from "./paths.mjs";

function defaults() {
  return { linear: true, days: { main: 30, active: 14, recent: 7 }, quietHours: 24 };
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
  if (isObject(user.days)) {
    for (const key of Object.keys(result.days)) {
      if (typeof user.days[key] === "number") result.days[key] = user.days[key];
    }
  }
  return result;
}
