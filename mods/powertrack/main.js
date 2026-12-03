// Superpowers side panel: which Claude Code session works on which spec, plan, Linear issue and
// pull request. The collector (powertrack/cli.mjs) writes <appHome>/data/powertrack/state.json;
// this view reads it, asks the collector for `doctor --json`, and runs `refresh` (the network part)
// only while the panel is shown. Display rules live in view-model.js.
//
// Preview props (`props().preview`) replace every live source, for screenshots: no collector
// calls, no folder watch, no timers, nothing written. Keys: state_file, open, setup ("hooks" | "node"),
// broken (a number: hook entries with a missing path, for the hooks screen), run_error, agents, repo
// (a path; the filter, All when absent), and pick ("repo" | "settings": draws that popup menu
// instead of the panel, with `linear` (boolean) and `doctor` (text) for settings).
//
// The header's popups (menus.js) are copies of this mod opened with `props: { pick }`.
// A copy opened with `props: { file }` is the Markdown viewer (viewer.js).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  exec, theme, layout, props, spaces, agents, panes, focused, shared, setShared, nextCommand, appHome, home, checking,
  readTextFile, watchFolder, openOverlay, window as appWindow,
} from "herdr";
import {
  parseState, problemLine, visibleWorks, repoLabel, toggleKey, pruneKeys, runningDurations, repoChoices, repoFilter,
  linearEnabled, sharedByIssue, firstLine, copyShown, screenOf, execFailure, viewerProps,
} from "./view-model.js";
import { initViewer, renderViewer } from "./viewer.js";
import { renderSetup, button } from "./setup.js";
import { workRow } from "./rows.js";
import { REQUEST, PICKS, prefs, savePrefs, initMenu, renderMenu, repoMenuHeight, REPO_MENU_W, SETTINGS_MENU } from "./menus.js";

const REFRESH_EVERY = 180000;
const REFRESH_ON_SHOW_AFTER = 60000;
const DOCTOR_ON_SHOW_AFTER = 60000;
const REFRESH_TICK = 30000;
const DURATION_TICK = 60000;
const WATCH_RETRY = 10000;
const WATCH_QUICK = 1000;
const CLI_TIMEOUT = 30000;
const REFRESH_TIMEOUT = 300000;
// Shared by every copy, so the refresh limits hold however many copies are open:
// the start time (ms) of the last refresh any copy started, and of one still running (or null).
const LAST_REFRESH = "powertrack.lastRefresh";
const REFRESHING = "powertrack.refreshing";
// Published for other mods: per strong Linear issue id, its work's stage, plan, tasks, PRs, terminal.
const BY_ISSUE = "powertrack.byIssue";
const sinceShared = (key) => { const at = Number(shared(key)); return at > 0 ? Date.now() - at : Infinity; };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// A preview path: absolute, "~/…", or relative to the home folder.
function homePath(path) {
  if (path.startsWith("/")) return path;
  return `${home()}/${path.replace(/^~\//, "")}`;
}

export default class Powertrack extends View {
  init(_props, cx) {
    // A viewer copy shows one file and nothing else.
    this.file = viewerProps(props());
    if (this.file) return initViewer(this, cx);
    const preview = props()?.preview;
    this.preview = preview && typeof preview === "object" ? preview : null;
    this.state = null;
    this.runError = null;
    this.doctor = null;
    // How the last doctor run failed: "start" (node cannot start), "other", or null.
    this.doctorFailure = null;
    this.doctorError = null;
    this.doctorAt = 0;
    this.doctorBusy = false;
    // From settings.json, read with state.json; decides what is published under BY_ISSUE.
    this.linear = true;
    this.published = undefined;
    this.consuming = false;
    // Open works: in preview, from the `open` prop and kept per copy; otherwise prefs().open.
    this.open = new Set(Array.isArray(this.preview?.open) ? this.preview.open : []);
    this.recentOpen = false;
    this.busy = false;
    this.wasShown = false;
    this.reloadToken = 0;
    this.lastText = undefined;
    this.installing = false;
    this.installError = null;
    this.conventionsBusy = false;
    this.conventionsError = null;
    this.dataDir = `${appHome()}/data/powertrack`;
    this.cliPath = `${appHome()}/mods/powertrack/powertrack/cli.mjs`;
    this.statePath = `${this.dataDir}/state.json`;
    this.settingsPath = `${this.dataDir}/settings.json`;
    const pick = props()?.pick ?? this.preview?.pick;
    this.pick = PICKS.has(pick) ? pick : null;
    if (typeof this.preview?.state_file === "string") this.statePath = homePath(this.preview.state_file);

    if (this.pick) return initMenu(this, cx);
    if (checking()) return;
    if (this.preview) {
      if (typeof this.preview.run_error === "string") this.runError = this.preview.run_error;
      if (typeof this.preview.state_file === "string") this.reload(cx);
      return;
    }
    this.reload(cx);
    this.loadDoctor(cx);
    this.watch(cx);
    // Timers keep running while the panel or the window is hidden; only fetch while it shows, and
    // at most once per REFRESH_EVERY across all copies (the tick only reads the shared start time).
    cx.timer.every(REFRESH_TICK, (cx) => { if (this.isShown()) this.refresh(cx, { minAge: REFRESH_EVERY }); });
    // Durations grow with time: redraw once a minute while one shows that is still running.
    cx.timer.every(DURATION_TICK, (cx) => { if (this.isShown() && runningDurations(this.shownWorks())) cx.notify(); });
    // `powertrack.refresh` (a key binding, a palette entry, `herdr-app do`) reaches every shown copy:
    // each one files the shared request, and exactly one shown copy takes it (takeRequest).
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "refresh") { setShared(REQUEST, Date.now()); cx.notify(); }
      }
    });
  }

  // Whether this copy is on screen, for refreshing (the rule: copyShown in view-model.js). The panel
  // copy is the copy of the powertrack block in the right panel's stack (`panel-body`), recognized
  // by having that block's props.
  shown() {
    const root = layout(), body = find(root, "panel-body");
    const own = body?.children?.find((c) => c.content?.mod === "powertrack");
    return copyShown({
      overlay: Boolean(props()?.overlay),
      panelCopy: Boolean(own) && JSON.stringify(props() ?? {}) === JSON.stringify(own.content.props ?? {}),
      panelActive: Boolean(own) && !find(root, "panel")?.hidden && body.active === own.id,
      paneInFocusedTab: panes().some((p) => p.mod === "powertrack" && p.tab === focused()?.tab),
    });
  }

  isShown() {
    return this.shown() && appWindow()?.visible === true;
  }

  // Runs the collector. A rejected exec comes back with code null and `failure`: "timeout", or
  // "start" when node could not start.
  async cli(args, timeout = CLI_TIMEOUT) {
    const started = Date.now();
    try {
      return await exec("node", [this.cliPath, ...args], { timeout });
    } catch (e) {
      const message = String(e?.message ?? e);
      return { code: null, stdout: "", stderr: message, failure: execFailure(message, Date.now() - started, timeout) };
    }
  }

  // Re-reads settings.json (outside preview) and state.json; an unreadable or missing state file
  // keeps what is already loaded, and nothing new redraws nothing.
  reload(cx) {
    const token = ++this.reloadToken, path = this.statePath;
    cx.spawn(async (cx) => {
      const settings = this.preview ? undefined : await readTextFile(this.settingsPath).catch(() => undefined);
      const text = await readTextFile(path).catch(() => null);
      if (token !== this.reloadToken) return;
      let changed = false;
      if (settings !== undefined && linearEnabled(settings) !== this.linear) {
        this.linear = !this.linear;
        changed = true;
      }
      if (text !== this.lastText) {
        this.lastText = text;
        const state = parseState(text);
        if (state !== null) {
          this.state = state;
          changed = true;
        }
      }
      if (changed) cx.notify();
    });
  }

  // Publishes BY_ISSUE when it differs from what this copy published last (a panel copy, from render).
  publish(cx) {
    if (this.preview || this.pick || this.state === null) return;
    const value = sharedByIssue(this.state, agents(), this.linear);
    const json = JSON.stringify(value);
    if (json === this.published) return;
    this.published = json;
    // Another copy may have published the same value already.
    cx.spawn(async () => { if (JSON.stringify(shared(BY_ISSUE)) !== json) setShared(BY_ISSUE, value); });
  }

  // Runs a popup's "refresh now" once this copy is shown and free; whichever panel copy gets there
  // first clears it, so one request makes one refresh. A request older than a refresh can take
  // (say, left over from before a restart) is dropped; a newer one waits out a running refresh.
  takeRequest(cx) {
    if (this.preview || this.pick || this.consuming || this.busy || !shared(REQUEST) || !this.isShown() || this.onSetup()) return;
    this.consuming = true;
    cx.spawn(async (cx) => {
      this.consuming = false;
      const at = Number(shared(REQUEST));
      if (!shared(REQUEST)) return;
      setShared(REQUEST, null);
      if (!(Date.now() - at < REFRESH_TIMEOUT)) return;
      this.refresh(cx, { force: true });
      cx.notify();
    });
  }

  // Runs `doctor --json`. A failure other than "node cannot start" keeps the last result and shows
  // the error line.
  loadDoctor(cx) {
    if (this.doctorBusy || this.preview) return;
    this.doctorBusy = true;
    this.doctorAt = Date.now();
    cx.spawn(async (cx) => {
      const r = await this.cli(["doctor", "--json"]);
      let doctor = null;
      if (r.code === 0) {
        try { doctor = JSON.parse(r.stdout); } catch { doctor = null; }
      }
      this.doctorBusy = false;
      this.doctorFailure = doctor ? null : r.failure === "start" ? "start" : "other";
      this.doctorError = doctor ? null : firstLine(r.stderr) ?? "powertrack doctor failed";
      if (doctor) this.doctor = doctor;
      cx.notify();
    });
  }

  // The data folder may not exist before the first hook event: a failed watch retries every 10 s.
  // A watch that answers within a second of starting waits a second, so the loop never spins.
  watch(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const started = Date.now();
        let changed = null;
        try { changed = await watchFolder(this.dataDir); } catch { changed = null; }
        if (!changed?.length) await cx.sleep(WATCH_RETRY);
        else if (Date.now() - started < WATCH_QUICK) await cx.sleep(WATCH_QUICK);
        this.reload(cx);
      }
    });
  }

  // A refresh any copy started less than `minAge` ms ago, or one still running, holds automatic ones.
  refreshHeld(minAge) {
    return sinceShared(LAST_REFRESH) < minAge || sinceShared(REFRESHING) < REFRESH_TIMEOUT;
  }

  // `powertrack refresh` with every local space's folder as a repo candidate. Callers redraw.
  // Automatic refreshes pass `minAge`; `force` (the refresh button, a settings change) skips the
  // limits but still records its start for the other copies.
  refresh(cx, { force = false, minAge = 0 } = {}) {
    if (this.busy || this.preview || this.onSetup() || (!force && this.refreshHeld(minAge))) return;
    const folders = [...new Set(spaces().filter((s) => !s.machine && s.folder).map((s) => s.folder))];
    this.busy = true;
    cx.spawn(async (cx) => {
      // Checked again where setShared is allowed: two copies may both have passed the check above
      // in one frame; the first task to get here records its start and the second one stops.
      if (!force && this.refreshHeld(minAge)) { this.busy = false; cx.notify(); return; }
      const started = Date.now();
      setShared(LAST_REFRESH, started);
      setShared(REFRESHING, started);
      const r = await this.cli(["refresh", ...folders.flatMap((f) => ["--repo", f])], REFRESH_TIMEOUT);
      if (shared(REFRESHING) === started) setShared(REFRESHING, null);
      this.runError = r.code === 0 ? null : firstLine(r.stderr) ?? "powertrack refresh failed";
      this.busy = false;
      this.reload(cx);
      cx.notify();
    });
  }

  currentAgents() {
    return Array.isArray(this.preview?.agents) ? this.preview.agents : agents();
  }

  // "loading" | "node" | "hooks" | "list".
  screen() {
    return screenOf({ preview: this.preview, doctor: this.doctor, doctorFailure: this.doctorFailure, hasState: this.state !== null });
  }

  // The setup screen is what this copy shows: no refresh then.
  onSetup() {
    const screen = this.screen();
    return screen === "node" || screen === "hooks";
  }

  setupKind() {
    return this.screen() === "node" ? "node" : "hooks";
  }

  nodeVersion() {
    return this.doctorFailure === "start" ? null : this.doctor?.node?.version ?? null;
  }

  // Hook entries whose recorded Node or cli.mjs path is gone (preview: `preview.broken`).
  brokenHooks() {
    if (this.preview) return Number(this.preview.broken) || 0;
    return Number(this.doctor?.hooks?.broken) || 0;
  }

  // The Node screen's Check again.
  checkAgain(cx) {
    this.loadDoctor(cx);
    cx.notify();
  }

  installHooks(cx) {
    if (this.installing || this.preview) return;
    this.installing = true;
    this.installError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.cli(["install"]);
      this.installing = false;
      if (r.code !== 0) this.installError = firstLine(r.stderr) ?? "powertrack install failed";
      this.loadDoctor(cx);
      cx.notify();
    });
  }

  addConventions(cx) {
    if (this.conventionsBusy || this.preview) return;
    this.conventionsBusy = true;
    this.conventionsError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.cli(["install", "--conventions"]);
      this.conventionsBusy = false;
      if (r.code !== 0) this.conventionsError = firstLine(r.stderr) ?? "powertrack install --conventions failed";
      this.loadDoctor(cx);
      cx.notify();
    });
  }

  dismissConventions(cx) {
    savePrefs({ conventionsDismissed: true });
    cx.notify();
  }

  renderConventions(t) {
    return v_flex().mx(10).mt(10).p(10).gap(6).rounded(8).bg(t.raised)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).text_size(12).child("Add tracker conventions to ~/.claude/CLAUDE.md"))
        .child(button("powertrack-conventions-add", this.conventionsBusy ? "Adding…" : "Add", t, (_e, cx) => this.addConventions(cx), true))
        .child(button("powertrack-conventions-dismiss", "Dismiss", t, (_e, cx) => this.dismissConventions(cx))))
      .when(Boolean(this.conventionsError), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.conventionsError)));
  }

  isOpen(key) {
    if (this.preview) return this.open.has(key);
    const open = prefs().open;
    return Array.isArray(open) && open.includes(key);
  }

  // From a click handler (savePrefs needs one).
  toggleOpen(key, cx) {
    if (this.preview) {
      if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
    } else {
      // Keys of works that left the state go at the same time.
      savePrefs({ open: pruneKeys(toggleKey(prefs().open, key), this.state) });
    }
    cx.notify();
  }

  // The repo filter (a path, or null for All), read fresh on every render: a choice made in the
  // repo popup lands in prefs and redraws every copy. Spaces on other machines give no default.
  currentRepo() {
    if (this.preview) return typeof this.preview.repo === "string" && this.preview.repo !== "" ? this.preview.repo : null;
    const space = spaces().find((s) => s.active);
    const local = Boolean(space) && !space.machine;
    return repoFilter(prefs().repo, repoChoices(this.state), local ? focused()?.cwd ?? null : null, local ? space.folder : null);
  }

  // The repo popup, from the header click. The popup reads state.json and the choice itself (menus.js); this copy's list only sizes it, and
  // the popup's list scrolls when it finds more.
  openRepoMenu() {
    if (this.preview) return;
    openOverlay({
      mod: "powertrack", kind: "popup", width: REPO_MENU_W, height: repoMenuHeight(repoChoices(this.state).length),
      props: { pick: "repo" },
    });
  }

  openSettingsMenu() {
    if (this.preview) return;
    openOverlay({ mod: "powertrack", kind: "popup", ...SETTINGS_MENU, props: { pick: "settings" } });
  }

  // The works whose rows are on screen (Recent only while unfolded).
  shownWorks() {
    const { active, recent } = visibleWorks(this.state, this.currentRepo());
    return this.recentOpen ? [...active, ...recent] : active;
  }

  renderHeader(t, active, repo) {
    return h_flex().h(44).flex_none().pl(14).pr(8).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Superpowers"))
      .child(div().text_size(11.5).text_color(t.muted).child(String(active)))
      .child(div().flex_1())
      .child(h_flex().id("powertrack-repo").min_w(0).h(26).px(6).gap(4).items_center().rounded(6).cursor_pointer()
        .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.openRepoMenu())
        .child(div().min_w(0).truncate().child(repoLabel(this.state, repo)))
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).flex_none().text_color(t.dim)))
      .child(div().id("powertrack-settings").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_size(15).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.openSettingsMenu())
        .child("⋯"))
      .child(div().id("powertrack-refresh").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.refresh(cx, { force: true }); cx.notify(); })
        .child(svg("mods/powertrack/refresh.svg").size(13).when(this.busy, (el) => el.spin(900))));
  }

  renderList(t) {
    const repo = this.currentRepo();
    const { active, recent } = visibleWorks(this.state, repo);
    const problem = problemLine(this.state, this.runError ?? this.doctorError);
    const conventions = this.doctor && this.doctor.conventions === false && !prefs().conventionsDismissed;
    const agents = this.currentAgents(), now = new Date();
    const empty = active.length === 0 && recent.length === 0;
    return [
      this.renderHeader(t, active.length, repo),
      ...(problem ? [div().flex_none().px(14).pt(8).text_size(12).text_color(t.blocked).truncate().child(problem)] : []),
      ...(conventions ? [this.renderConventions(t)] : []),
      v_flex().id("powertrack-list").flex_1().min_h(0).overflow_y_scrollbar().py(6)
        .when(empty, (el) => el.child(v_flex().px(14).py(8).gap(4)
          .child(div().text_size(12.5).text_color(t.muted).child("No Superpowers work in progress."))
          .child(div().text_size(12).text_color(t.dim).child("Rows appear when a session starts brainstorming or executes a plan."))))
        .children(active.map((work) => workRow(this, work, agents, t, now)))
        .when(recent.length > 0, (el) => el
          .child(h_flex().id("powertrack-recent").h(30).flex_none().mt(6).pl(14).pr(12).gap(8).items_center().cursor_pointer()
            .border_t(1).border_color(t.border).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.recentOpen = !this.recentOpen; cx.notify(); })
            .child(div().text_size(12).font_semibold().text_color(t.muted).child("Recent"))
            .child(div().text_size(11.5).text_color(t.dim).child(String(recent.length)))
            .child(div().flex_1())
            .child(svg(`mods/workspace-chrome/${this.recentOpen ? "chevron-down" : "chevron-right"}.svg`).size(11).text_color(t.dim)))
          .when(this.recentOpen, (el) => el.children(recent.map((work) => workRow(this, work, agents, t, now, { sessions: false }))))),
    ];
  }

  render(cx) {
    const t = theme();
    if (this.file) return renderViewer(this, t);
    if (this.pick) return renderMenu(this, t);
    if (!this.preview && !checking()) {
      // Coming into view after a while away: doctor again (the hooks may have changed) and one refresh.
      const now = this.isShown();
      if (now && !this.wasShown) {
        if (Date.now() - this.doctorAt >= DOCTOR_ON_SHOW_AFTER) this.loadDoctor(cx);
        this.refresh(cx, { minAge: REFRESH_ON_SHOW_AFTER });
      }
      this.wasShown = now;
      this.takeRequest(cx);
      this.publish(cx);
    }
    const screen = this.screen();
    const root = v_flex().id("powertrack").size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13);
    if (screen === "loading")
      return root.child(div().p(14).text_color(this.doctorError ? t.blocked : t.dim).child(this.doctorError ?? "Loading…"));
    if (screen === "node" || screen === "hooks") return root.child(renderSetup(this, t));
    return root.children(this.renderList(t));
  }
}
