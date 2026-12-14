// The Markdown viewer: a copy of this mod opened with `props: { file }` (a tab per file, from a click
// on a spec or a plan in the panel). Such a copy draws only the file: no collector, no timers, no
// network. It reads the file again whenever its folder changes. Functions take the view, like
// renderMenu(view, t).
import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { checking, readTextFile, watchFolder } from "herdr";
import { fileName } from "./view-model.js";
import { button } from "./setup.js";
import { openInEditor } from "./menus.js";

const WATCH_RETRY = 10000;
const WATCH_QUICK = 1000;
const folderOf = (path) => path.replace(/\/[^/]*$/, "") || "/";

// Reads the file; an unreadable one (missing, or over Herdr's 1 MiB limit) leaves `text` null.
async function load(view, cx) {
  const text = await readTextFile(view.file).catch(() => null);
  if (text === view.text && view.loaded) return;
  view.text = text;
  view.loaded = true;
  cx.notify();
}

export function initViewer(view, cx) {
  view.text = null;
  view.loaded = false;
  if (checking()) return;
  cx.spawn(async (cx) => {
    await load(view, cx);
    // A failed watch retries every 10 s; one that answers within a second waits a second, so the
    // loop never spins (the same rule as the panel's watch).
    for (;;) {
      const started = Date.now();
      let changed = null;
      try { changed = await watchFolder(folderOf(view.file)); } catch { changed = null; }
      if (!changed?.length) await cx.sleep(WATCH_RETRY);
      else if (Date.now() - started < WATCH_QUICK) await cx.sleep(WATCH_QUICK);
      await load(view, cx);
    }
  });
}

export function renderViewer(view, t) {
  const body = !view.loaded
    ? div().p(16).text_color(t.dim).child("Loading…")
    : view.text === null
      ? v_flex().p(16).gap(4)
        .child(div().text_color(t.muted).child("Cannot show this file."))
        .child(div().text_size(12).text_color(t.dim).child(`${view.file} is missing, unreadable or larger than 1 MiB.`))
      : div().px(20).py(14).child(TextView.markdown("powertrack-viewer-text", view.text).selectable(true).raw_html(false));
  return v_flex().id("powertrack-viewer").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
    .child(h_flex().h(40).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().font_semibold().child(fileName(view.file)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(view.file))
      .child(button("powertrack-viewer-open", "Open in editor", t, () => void openInEditor(view.file))))
    .child(v_flex().id("powertrack-viewer-scroll").flex_1().min_h(0).overflow_y_scrollbar().child(body));
}
