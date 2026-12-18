// Cmd-click on a terminal link (Herdr's link handlers, the rule in mod.json): a spec or plan path
// opens in the viewer, the way a click in the panel does; everything else goes to the next handler.
import { linkTarget } from "./view-model.js";
import { prefs, openViewer } from "./open.js";

export function handleLink(click) {
  const path = linkTarget(click?.link, prefs());
  if (!path) return "pass";
  openViewer(path);
  return "handled";
}
