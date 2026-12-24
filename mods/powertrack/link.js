// Cmd-click on a terminal link (Herdr's link handlers, the rule in mod.json): a .md path in a
// configured spec or plan folder opens in the viewer, the way a click in the panel does;
// everything else goes to the next handler. Never throws: a thrown error would stop the click.
import { appHome, readTextFile } from "herdr";
import { linkTarget, linkDirs } from "./view-model.js";
import { prefs, openViewer } from "./open.js";

export async function handleLink(click) {
  try {
    const text = await readTextFile(`${appHome()}/data/powertrack/settings.json`).catch(() => null);
    const path = linkTarget(click?.link, prefs(), linkDirs(text));
    if (!path) return "pass";
    openViewer(path);
    return "handled";
  } catch {
    return "pass";
  }
}
