import { homedir } from "node:os";
import { join } from "node:path";

// Data folder: POWERTRACK_DATA, else $HERDR_APP_HOME/data/powertrack,
// else ~/.config/herdr-app/data/powertrack.
export function dataDir(env = process.env) {
  if (env.POWERTRACK_DATA) return env.POWERTRACK_DATA;
  if (env.HERDR_APP_HOME) return join(env.HERDR_APP_HOME, "data", "powertrack");
  return join(env.HOME || homedir(), ".config", "herdr-app", "data", "powertrack");
}

export function paths(env = process.env) {
  const root = dataDir(env);
  return {
    root,
    events: join(root, "events"),
    plans: join(root, "plans"),
    state: join(root, "state.json"),
    cache: join(root, "cache.json"),
    settings: join(root, "settings.json"),
    lock: join(root, "build.lock"),
  };
}
