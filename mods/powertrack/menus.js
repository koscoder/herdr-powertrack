// The header's popup menus: the repo picker and settings. Each is a copy of this mod opened with
// `props: { pick: "repo" | "settings" }` (or drawn in a tab with `preview.pick`). Such a copy draws
// only its menu: no watch, no timers, no refresh. It talks to the panel copies through shared state:
// prefs().repo for the repo choice, REQUEST for "refresh now". The repo popup reads state.json once
// when it opens (its only props are plain strings: `pick`, and `overlay` from Herdr); the settings
// popup's one collector call is `doctor` (read-only), on the Run doctor press. Functions take the
// view, like renderSetup(view, t).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input } from "gpui-base";
import { props, shared, setShared, checking, readTextFile, writeTextFile, closeOverlay, exec } from "herdr";
import { repoChoices, linearEnabled, settingsWithLinear, codeBlock, firstLine, parseState, opensInHerdr, editorCommand } from "./view-model.js";

const ICON = "mods/workspace-chrome";

// Shared state used by the panel and its popups.
// Preferences shared by every copy (a layout rebuild starts copies over; localStorage is per props).
export const PREFS = "powertrack.prefs";
// A popup's "refresh now": the time (ms) it was asked; a panel copy runs it and clears it.
export const REQUEST = "powertrack.request";
export const prefs = () => { const p = shared(PREFS); return p && typeof p === "object" && !Array.isArray(p) ? p : {}; };
// Only from a handler or a cx.spawn task: setShared needs a live host call.
export const savePrefs = (change) => setShared(PREFS, { ...prefs(), ...change });

export const PICKS = new Set(["repo", "settings"]);
// Opens a file with the Editor setting; when that program fails to start or exits with an error,
// with the system's app instead.
export async function openInEditor(path) {
  const { cmd, args } = editorCommand(prefs(), path);
  const r = await exec(cmd, args).catch(() => null);
  if (cmd !== "open" && (!r || r.code !== 0)) await exec("open", [path]).catch(() => {});
}

export const BROKEN_SETTINGS = "settings.json is not valid JSON; fix it first";

// Sizes for openOverlay.
const MENU_ROW = 28, MENU_PAD = 5, MENU_TITLE = 26, MENU_RULE = 9, MENU_MAX = 360;
export const REPO_MENU_W = 240;
export const SETTINGS_MENU = { width: 340, height: 470 };
export const repoMenuHeight = (count) => Math.min(MENU_MAX, 2 * MENU_PAD + MENU_TITLE + MENU_RULE + (count + 1) * MENU_ROW + 2);

// --- Controller: a popup copy's state and actions. ---

export function initMenu(view, cx) {
  view.settingsText = undefined;
  view.linearBusy = false;
  view.linearError = null;
  view.doctorText = null;
  view.doctorRunning = false;
  if (view.pick === "settings") {
    // Only from init: an input state needs a live host call. Every change is saved at once.
    view.editorInput = InputState.new({ placeholder: "open (the system's app)", value: view.preview ? "" : String(prefs().editor ?? "") });
    view.editorInput.on("change", (_e, cx) => { if (!view.preview) savePrefs({ editor: view.editorInput.value().trim() }); cx.notify(); });
  }
  const preview = view.preview;
  if (preview) {
    view.previewRepo = typeof preview.repo === "string" ? preview.repo : "";
    view.previewLinear = preview.linear !== false;
    if (typeof preview.doctor === "string") view.doctorText = preview.doctor;
    if (view.pick === "repo" && typeof preview.state_file === "string" && !checking()) view.reload(cx);
    return;
  }
  if (view.pick === "repo" && !checking()) {
    cx.spawn(async (cx) => {
      const state = parseState(await readTextFile(view.statePath).catch(() => null));
      if (state !== null) { view.state = state; cx.notify(); }
    });
  }
  if (view.pick === "settings" && !checking()) {
    cx.spawn(async (cx) => {
      view.settingsText = await readTextFile(view.settingsPath).catch(() => null);
      cx.notify();
    });
  }
}

const closeMenu = () => { if (props()?.overlay) closeOverlay(props().overlay); };

// From a click: saves the choice for every panel copy and closes the popup.
function pickRepo(view, path, cx) {
  if (view.preview) { view.previewRepo = path; cx.notify(); return; }
  savePrefs({ repo: path });
  closeMenu();
}

// From a click or a task: the panel copies pick the request up (main.js takeRequest).
function requestRefresh(view) {
  if (!view.preview) setShared(REQUEST, Date.now());
}

const menuLinear = (view) => (view.preview ? view.previewLinear : linearEnabled(view.settingsText));

// Writes the flag the person sees flipped into settings.json, keeping its other keys. A file that
// is not a JSON object is left alone. A write that loses to another writer re-reads the file and
// tries once more. Then: refresh now.
function toggleLinear(view, cx) {
  if (view.preview) { view.previewLinear = !view.previewLinear; cx.notify(); return; }
  if (view.linearBusy || view.settingsText === undefined) return;
  const on = !menuLinear(view);
  view.linearBusy = true;
  view.linearError = null;
  cx.notify();
  cx.spawn(async (cx) => {
    let error = null, old = view.settingsText;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        old = await readTextFile(view.settingsPath).catch(() => undefined);
        if (old === undefined) break;
        view.settingsText = old;
      }
      const text = settingsWithLinear(old, on);
      if (text === null) { error = BROKEN_SETTINGS; break; }
      try {
        await writeTextFile(view.settingsPath, text, old);
        view.settingsText = text;
        error = null;
        break;
      } catch (e) {
        error = firstLine(String(e?.message ?? e)) ?? "Could not write settings.json";
      }
    }
    view.linearBusy = false;
    if (error) view.linearError = error;
    else requestRefresh(view);
    cx.notify();
  });
}

function runDoctor(view, cx) {
  if (view.preview || view.doctorRunning) return;
  view.doctorRunning = true;
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await view.cli(["doctor"]);
    const text = [r.stdout, r.stderr].map((s) => String(s ?? "").trim()).filter(Boolean).join("\n");
    view.doctorText = text || `powertrack doctor exited with code ${r.code}`;
    view.doctorRunning = false;
    cx.notify();
  });
}

// The popup's size. A popup sizes itself to its content, so the menu box takes this size itself
// (less the frame's 1 px border); a list or text area inside then has room to scroll in.
const menuSize = (view) => (view.pick === "repo"
  ? { width: REPO_MENU_W, height: repoMenuHeight(repoChoices(view.state).length) }
  : SETTINGS_MENU);

function menuFor(view, t) {
  const size = menuSize(view);
  if (view.pick === "repo") {
    // The current choice by the panel's own rule (prefs().repo, else the default repo).
    return repoMenu({
      choices: repoChoices(view.state),
      current: view.preview ? view.previewRepo : view.currentRepo() ?? "",
      onPick: (path, cx) => pickRepo(view, path, cx),
    }, t, size);
  }
  return settingsMenu({
    linear: menuLinear(view),
    linearBusy: view.linearBusy || (!view.preview && view.settingsText === undefined),
    linearError: view.linearError,
    inHerdr: view.preview ? view.previewFiles !== false : opensInHerdr(prefs()),
    doctor: view.doctorText === null ? null : codeBlock(view.doctorText),
    doctorRunning: view.doctorRunning,
    editorInput: view.editorInput,
    onLinear: (_e, cx) => toggleLinear(view, cx),
    onFiles: (_e, cx) => {
      if (view.preview) view.previewFiles = view.previewFiles === false;
      else savePrefs({ systemFiles: opensInHerdr(prefs()) });
      cx.notify();
    },
    onRefresh: () => { requestRefresh(view); closeMenu(); },
    onDoctor: (_e, cx) => runDoctor(view, cx),
  }, t, size);
}

export function renderMenu(view, t) {
  const menu = menuFor(view, t);
  if (!view.preview) return menu;
  // In preview the menu sits in a tab: give it the popup's size and a border to judge it by.
  const size = menuSize(view);
  return div().size_full().p(20).bg(t.canvas)
    .child(div().w(size.width).h(size.height).rounded(8).overflow_hidden().border_1().border_color(t.border).child(menu));
}

// --- Elements. ---

const menuTitle = (text, t) => div().h(MENU_TITLE).flex_none().px(8).pt(4).text_size(11).text_color(t.dim).truncate().child(text);
const rule = (t) => div().mx(6).my(4).h(1).flex_none().bg(t.border);

function menuRow(id, label, t, onClick, { on = false, hint = null } = {}) {
  return h_flex().id(id).h(MENU_ROW).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click(onClick)
    .child(div().flex_1().min_w(0).truncate().child(label))
    .when(Boolean(hint), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(hint)))
    .when(on, (el) => el.child(svg(`${ICON}/check.svg`).size(12).flex_none().text_color(t.accent)));
}

const menuBox = (id, t, size) => v_flex().id(id).w(size.width - 2).h(size.height - 2).flex_none().p(MENU_PAD).bg(t.popover).text_size(12.8).text_color(t.foreground);

// `All`, then each repo; the shown one has a check. `current` is a path, or "" for All.
function repoMenu({ choices, current, onPick }, t, size) {
  return menuBox("powertrack-repo-menu", t, size)
    .child(menuTitle("Show works of", t))
    .child(menuRow("powertrack-repo-all", "All", t, (_e, cx) => onPick("", cx), { on: current === "" }))
    .child(rule(t))
    .child(v_flex().id("powertrack-repo-scroll").flex_1().min_h(0).overflow_y_scrollbar()
      .children(choices.map((c) => menuRow(`powertrack-repo-${c.path}`, c.name, t, (_e, cx) => onPick(c.path, cx), { on: c.path === current }))));
}

function toggle(on, busy, t) {
  return div().w(28).h(16).flex_none().rounded(8).p(2).flex().items_center()
    .bg(on ? t.accent : t.input).when(on, (el) => el.justify_end()).when(busy, (el) => el.opacity(0.5))
    .child(div().size(12).rounded(6).bg(on ? t.accent_foreground : t.background));
}

// The Linear switch, Refresh now, Run doctor and the doctor's output (Markdown, or null before a run).
function settingsMenu({ linear, linearBusy, linearError, inHerdr, doctor, doctorRunning, editorInput, onLinear, onFiles, onRefresh, onDoctor }, t, size) {
  return menuBox("powertrack-settings-menu", t, size)
    .child(menuTitle("Superpowers", t))
    .child(h_flex().id("powertrack-linear").h(40).flex_none().px(8).gap(10).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onLinear)
      .child(v_flex().flex_1().min_w(0)
        .child(div().child("Linear"))
        .child(div().text_size(11).text_color(t.dim).truncate().child("Issue status from the linear CLI")))
      .child(toggle(linear, linearBusy, t)))
    .when(Boolean(linearError), (el) => el.child(div().px(8).pb(4).text_size(11.5).text_color(t.blocked).child(linearError)))
    .child(h_flex().id("powertrack-files").h(40).flex_none().px(8).gap(10).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onFiles)
      .child(v_flex().flex_1().min_w(0)
        .child(div().child("Open files in Herdr"))
        .child(div().text_size(11).text_color(t.dim).truncate().child("Specs and plans in a tab; off: the editor")))
      .child(toggle(inHerdr, false, t)))
    .child(v_flex().id("powertrack-editor").flex_none().px(8).py(4).gap(4)
      .child(h_flex().gap(6).items_baseline()
        .child(div().child("Editor"))
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).truncate().child("a command, such as zed; the file goes last")))
      .child(h_flex().h(26).px(8).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
        .when(Boolean(editorInput), (el) => el.child(Input.new(editorInput).flex_1().h_full().text_size(12.5).text_color(t.foreground)))))
    .child(menuRow("powertrack-refresh-now", "Refresh now", t, onRefresh))
    .child(menuRow("powertrack-run-doctor", "Run doctor", t, onDoctor, { hint: doctorRunning ? "Running…" : null }))
    .child(rule(t))
    .child(v_flex().id("powertrack-doctor").flex_1().min_h(0).overflow_y_scrollbar().px(4)
      .child(doctor === null
        ? div().px(4).py(4).text_size(11.5).text_color(t.dim).child("Run doctor checks the hooks, the data folder, gh and linear.")
        : TextView.markdown("powertrack-doctor-text", doctor).selectable(true).text_size(11.5)));
}
