// Opening a spec or plan in this mod's viewer, shared by the panel (rows.js) and the terminal link
// handler (link.js). No UI imports: the link handler runs without a view.
import { run, spaces, shared } from "herdr";
import { fileName, fileTab } from "./view-model.js";

// Preferences shared by every copy (a layout rebuild starts copies over; localStorage is per props).
export const PREFS = "powertrack.prefs";
export const prefs = () => { const p = shared(PREFS); return p && typeof p === "object" && !Array.isArray(p) ? p : {}; };

// A tab per file, named after the file: a second open shows the tab that is already there.
export function openViewer(path) {
  const name = fileName(path);
  const tab = fileTab(spaces(), name);
  if (tab) run("tab.select", { id: tab });
  else run("tab.new", { name, mod: "powertrack", props: { file: path } });
}
