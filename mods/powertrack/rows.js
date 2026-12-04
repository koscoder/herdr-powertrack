// Rows of the work list: a work (issue, title, summary, sessions) and, when open, its spec,
// plans, the active plan's tasks and unplanned PRs. Every text and colour name comes from view-model.js.
// `view` gives `isOpen(key)` and `toggleOpen(key, cx)`.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, spaces } from "herdr";
import {
  issueChip, summaryLine, formatDuration, joinSessions, needsYou, sessionChip, issueText, activePlanIndex, planLine,
  markColor, prChip, prPlaceholder, taskRows, otherPrs, fileName, planHead, planFile, planTerminal, plannedRows, specFile, cleanTitle, safeUrl, fileTab, opensInHerdr,
} from "./view-model.js";
import { prefs } from "./menus.js";

const ICON = "mods/workspace-chrome";
// Text after the fold chevron starts here, so the lines under the first one line up with the title.
const INDENT = 18;

// A spec or plan file opens in this mod's viewer (viewer.js), a tab per file named after the file:
// a second click shows the tab that is already there. With the setting off, in the system's app.
function openFile(path) {
  if (!opensInHerdr(prefs())) return void exec("open", [path]).catch(() => {});
  const name = fileName(path);
  const tab = fileTab(spaces(), name);
  if (tab) run("tab.select", { id: tab });
  else run("tab.new", { name, mod: "powertrack", props: { file: path } });
}
// Only https URLs, through the runtime's own opener.
const openUrl = (url, cx) => { const safe = safeUrl(url); if (safe) cx.open_url(safe); };

// A click target inside a row: does its own thing and stops the row from folding.
function link(el, id, onClick) {
  return el.id(id).cursor_pointer().hover((s) => s.underline())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); });
}

// done: a check; running: a dot; pending: a ring; unknown: a dash.
function markIcon(mark, t) {
  const color = t[markColor(mark)];
  const box = div().size(14).flex_none().flex().items_center().justify_center();
  if (mark === "done") return box.child(svg(`${ICON}/check.svg`).size(12).text_color(color));
  if (mark === "running" || mark === "blocked") return box.child(div().size(7).rounded(4).bg(color));
  if (mark === "pending") return box.child(div().size(7).rounded(4).border(1.5).border_color(color));
  return box.child(svg(`${ICON}/minus.svg`).size(11).text_color(color));
}

const fold = (isOpen, t) => svg(`${ICON}/${isOpen ? "chevron-down" : "chevron-right"}.svg`).size(11).flex_none().text_color(t.dim);

function sessionsLine(work, agents, t) {
  const sessions = joinSessions(work, agents);
  if (sessions.length === 0) return null;
  return h_flex().pl(INDENT).gap_x(12).gap_y(2).flex_wrap().items_center().text_size(12).children(sessions.map((s, i) => {
    const chip = sessionChip(s);
    // joinSessions reorders sessions as agents come and go: the id follows the session, not its place.
    const el = h_flex().id(`session-${work.key}-${s.session_id ?? s.term ?? i}`).gap(5).items_center().min_w(0)
      .child(div().size(7).flex_none().rounded(4).bg(t[chip.dot]))
      .child(div().min_w(0).truncate().text_color(t[chip.color]).child(chip.text));
    return s.pane
      ? el.cursor_pointer().hover((st) => st.underline()).on_click((_e, cx) => { cx.stop_propagation(); run("pane.focus", { pane: s.pane }); })
      : el;
  }));
}

// A work: first line folds and unfolds; under it the summary and duration, then (with `sessions`) the sessions.
export function workRow(view, work, agents, t, now, { sessions = true } = {}) {
  const isOpen = view.isOpen(work.key);
  const chip = issueChip(work);
  const id = chip && issueText(chip);
  const blocked = needsYou(work, agents);
  const head = h_flex().id(`work-head-${work.key}`).h(22).gap(6).items_center().cursor_pointer()
    .on_click((_e, cx) => view.toggleOpen(work.key, cx))
    .child(div().w(INDENT - 6).flex_none().flex().items_center().child(fold(isOpen, t)))
    .when(Boolean(chip), (el) => {
      const idEl = div().flex_none().text_color(t[id.color]).child(id.text);
      return el.child(safeUrl(work.issue.url) ? link(idEl, `issue-${work.key}`, (cx) => openUrl(work.issue.url, cx)) : idEl)
        .child(div().flex_none().text_color(t.dim).child("·"));
    })
    .child(div().flex_1().min_w(0).truncate().child(cleanTitle(work.title)))
    .when(Boolean(chip?.status), (el) => el.child(div().flex_none().pl(4).text_size(11.5).text_color(t.muted).child(chip.status)));
  // The summary wraps (its stage is the point); the duration stays at the right of its first line.
  const summary = h_flex().pl(INDENT).gap(8).items_start().text_size(12)
    .child(div().flex_1().min_w(0).text_color(t.muted).child(summaryLine(work)))
    .child(div().flex_none().text_size(11.5).text_color(t.dim).child(formatDuration(work.started_at, work.done_at, now)));
  const people = sessions ? sessionsLine(work, agents, t) : null;
  return v_flex().id(`work-${work.key}`).flex_none().pl(blocked ? 6 : 8).pr(12).py(6).gap(2)
    .when(blocked, (el) => el.border_l(2).border_color(t.blocked))
    .hover((s) => s.bg(t.hover))
    .child(head)
    .child(summary)
    .when(Boolean(people), (el) => el.child(people))
    .when(isOpen, (el) => el.child(planRows(view, work, agents, t, now)));
}

// PR chips, each opening its URL; `key` makes their ids unique.
const prChips = (items, key, t) => items.map(({ number, chip, url }) => {
  const el = div().flex_none().text_color(t[chip.color]).child(chip.text);
  return safeUrl(url) ? link(el, `pr-${key}-${number}`, (cx) => openUrl(url, cx)) : el;
});

// Plan number column; line 2 starts under the title.
const NUMBER_W = 16, MARK_W = 14, GAP = 6;

// Line 1: mark, number, title, task counter. Line 2 (when there is anything): PRs, then the duration.
function planRow(work, plan, index, t, now) {
  const line = planLine(plan, now);
  const head = planHead(plan, index);
  const key = `${work.key}-${plan.path}`;
  const dash = prPlaceholder(line);
  const prs = line.prs.map((pr) => ({ number: pr.number, chip: prChip(pr), url: pr.url }));
  const title = div().flex_1().min_w(0).truncate().child(head.title);
  const second = prs.length > 0 || Boolean(line.duration);
  const terminal = planTerminal(work, plan);
  return v_flex()
    .child(h_flex().h(22).gap(GAP).items_center()
      .child(markIcon(line.mark, t))
      .child(div().w(NUMBER_W).flex_none().text_color(t.muted).child(head.number))
      .child(work.repo ? link(title, `plan-${key}`, () => openFile(planFile(work, plan))) : title)
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(line.counter))
      .when(Boolean(terminal), (el) => el.child(div().id(`plan-terminal-${key}`).size(18).flex_none().flex().items_center().justify_center()
        .rounded(4).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`Open a terminal in ${terminal.folder}`)
        .on_click((_e, cx) => { cx.stop_propagation(); run("tab.new", terminal); })
        .child(svg(`${ICON}/terminal.svg`).size(12).text_color(t.muted)))))
    .when(second, (el) => el.child(h_flex().pl(MARK_W + NUMBER_W + 2 * GAP).pb(2).gap_x(8).gap_y(1).flex_wrap().items_center().text_size(11.5)
      .children(prChips(prs, key, t))
      .when(prs.length === 0 && Boolean(dash), (el) => el.child(div().flex_none().text_color(t.dim).child(dash)))
      .when(Boolean(line.duration), (el) => el.child(div().flex_none().text_color(t.dim).child(line.duration)))));
}

// A plan the spec declares and nobody has written yet: nothing to click.
function plannedRow(row, t) {
  return h_flex().h(22).gap(GAP).items_center().text_color(t.dim)
    .child(markIcon("pending", t))
    .child(div().w(NUMBER_W).flex_none().child(row.number))
    .child(div().flex_1().min_w(0).truncate().child(row.title));
}

function taskRow(row, t) {
  return h_flex().h(20).pl(20).gap(6).items_center().text_size(12)
    .child(markIcon(row.mark, t))
    .child(div().flex_none().text_color(t.muted).child(row.number))
    .when(Boolean(row.label), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(row.label)));
}

// An open work's details: spec, plans (tasks under the active one), PRs outside plans.
export function planRows(view, work, agents, t, now) {
  const plans = work.plans ?? [];
  const active = activePlanIndex(work);
  const other = otherPrs(work);
  const label = (text) => div().flex_none().text_color(t.muted).child(text);
  const rows = [];
  if (work.spec?.path) {
    const name = div().flex_1().min_w(0).truncate().child(fileName(work.spec.path));
    rows.push(h_flex().h(22).gap(6).items_center()
      .child(label("Spec"))
      .child(work.repo ? link(name, `spec-${work.key}`, () => openFile(specFile(work))) : name)
      .when(Boolean(work.spec.approved), (el) => el.child(svg(`${ICON}/check.svg`).size(12).flex_none().text_color(t.done))));
  }
  plans.forEach((plan, i) => {
    rows.push(planRow(work, plan, i, t, now));
    if (i === active) rows.push(...taskRows(plan).map((row) => taskRow(row, t)));
  });
  rows.push(...plannedRows(work).map((row) => plannedRow(row, t)));
  if (other.length > 0) {
    rows.push(h_flex().pt(3).gap(6).items_start()
      .child(label("Other PRs"))
      .child(h_flex().flex_1().min_w(0).pt(1).gap_x(8).gap_y(1).flex_wrap().items_center().text_size(11.5)
        .children(prChips(other, `${work.key}-other`, t))));
  }
  return v_flex().id(`plans-${work.key}`).pl(INDENT).pt(4).text_size(12.5).children(rows);
}

