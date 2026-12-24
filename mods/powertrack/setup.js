// The setup screen: shown until Claude Code's hooks are in place, or while Node is missing or too old.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";

const RECORDS = [
  "Adds six hook entries to ~/.claude/settings.json and keeps a backup. Your other hooks stay as they are.",
  "Records: session start and end, Superpowers and herdrpowers skill names, paths of spec, plan and ledger files a session reads or writes, pull request numbers, Linear issue IDs.",
  "Never records: your messages, file contents, command output.",
];

// A small button; `primary` uses the theme's solid colors.
export function button(id, label, t, onClick, primary = false) {
  return div().id(id).h(26).px(10).flex().flex_none().items_center().rounded(6).cursor_pointer().text_size(12)
    .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
    .when(!primary, (el) => el.bg(t.background).border_1().border_color(t.border).hover((s) => s.bg(t.hover)))
    .on_click(onClick).child(label);
}

const BROKEN_HOOKS = "The installed hooks point at a Node.js or a file that no longer exists.";

// `view.setupKind()` says which form: "node" (the Node requirement and Check again, which runs
// doctor again) or "hooks" (Install hooks; above it a warning when installed hooks are broken).
export function renderSetup(view, t) {
  const kind = view.setupKind();
  const bullet = (text) => h_flex().gap(8).items_start().py(3)
    .child(div().w(10).flex_none().text_color(t.dim).child("•"))
    .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(text));
  const error = (text) => div().text_size(12).text_color(t.blocked).child(text);
  const action = kind === "node"
    ? v_flex().gap(8)
      .child(div().text_size(12.5).text_color(t.blocked).child(`Node.js 20 or newer is required. Found: ${view.nodeVersion() ?? "none"}.`))
      .child(h_flex().child(button("powertrack-check-again", view.doctorBusy ? "Checking…" : "Check again", t,
        (_e, cx) => view.checkAgain(cx), true).h(30).px(14)))
    : v_flex().gap(8)
      .when(view.brokenHooks() > 0, (el) => el.child(div().text_size(12.5).text_color(t.blocked).child(BROKEN_HOOKS)))
      .child(h_flex().child(button("powertrack-install", view.installing ? "Installing…" : "Install hooks", t,
        (_e, cx) => view.installHooks(cx), true).h(30).px(14)))
      .when(Boolean(view.installError), (el) => el.child(error(view.installError)));
  return v_flex().id("powertrack-setup").flex_1().min_h(0).overflow_y_scrollbar().px(16).pt(18).pb(16)
    .child(div().pb(6).text_size(17).font_semibold().child("Superpowers workflow tracker"))
    .child(div().pb(16).text_size(12.5).text_color(t.muted)
      .child("Shows which Claude Code session works on which spec, plan, Linear issue and pull request. It only reads; it never changes your Superpowers workflow."))
    .child(div().pb(6).text_size(13).font_semibold().child('What "Install hooks" does'))
    .child(v_flex().pb(16).children(RECORDS.map(bullet)))
    .child(action)
    .when(Boolean(view.doctorError), (el) => el.child(div().pt(8).child(error(view.doctorError))));
}
