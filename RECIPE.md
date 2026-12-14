# powertrack

A side panel that follows the Superpowers workflow in Claude Code across several sessions at once:
for every spec it shows the Linear issue, the plans with their task progress and pull requests, the
stage, and the sessions working on it, with a click to each session's terminal. It only watches; a
small collector fed by Claude Code hooks does the bookkeeping.

![powertrack](preview.png)

## What you see

The panel is a column the width of Herdr's side panel (it is built for about 360–420px and wraps
below that), with the theme's `background`, a 1px `border` and 10px rounded corners.

- **Header**, 44px, a bottom border. `Superpowers` in semibold, the count of active works in
  `muted` 11.5px, then on the right: the repository filter (the repo's name and a chevron, `muted`
  12px, a hover background), a `⋯` button (settings) and a refresh icon that spins while a refresh runs.
- **A problem line** in `blocked` 12px under the header, only when the collector reports problems
  (for example `gh` not signed in), at most two joined with `·` and `(+N more)`.
- **A conventions row** when the tracker conventions are missing from `~/.claude/CLAUDE.md`: one
  sentence and the buttons `Add` and `Dismiss`.
- **The works**, newest activity first, each a block with 8px left padding:
  - Line 1, 22px: a fold chevron, the Linear issue id in `accent` (a link) and `·`, the work's title
    (the spec's H1 without backticks, truncated), the issue status in `muted` 11.5px on the right.
  - Line 2, 12px `muted`: the stage summary, wrapping, such as `Plan 3 of 4 · 3/7 tasks · review, round 1`,
    `Brainstorming`, `Writing spec`, `1 of 4 plans merged`, `Plan 1 of 1 · PR #289 open`; the work's
    duration on the right in `dim` 11.5px (`4d 3h`).
  - Line 3: one chip per session: a 7px dot in the agent's status color and the session's label (the
    tab's name, else the agent's own title, else `space · tab N`).
  - Open, below: `Spec` and the spec's file name (a link) with a check when a plan exists; then one row
    per plan: a mark (check for merged or done, a dot for running or in review, a ring for not started,
    a dash for unknown), its number, its title without a trailing "Implementation Plan" (a link),
    the task counter `3/7`, and a terminal icon. Under it the plan's PRs (`#278 merged`) and duration.
    Under the current plan its tasks: started tasks one per row with their state (`review · round 1`,
    `in progress`, `blocked` with a dot in `blocked`, also named in line 2 as `task 5 blocked`), runs of three or more finished tasks folded (`1–3 done`), runs of pending tasks
    folded (`6–7`). Plans a spec declares but nobody has written yet follow in `dim` with a ring and
    their title or `Not planned yet`. Last, `Other PRs`: PRs with the issue id in their title that no
    plan claims.
- **Recent**, a row with a top border and a count, folded: works that finished in the last 7 days.
- An empty list says `No Superpowers work in progress.`
- **Setup screen** instead of the list until the hooks are installed: what the hooks record and
  never record, and `Install hooks`; or, when Node.js 20+ is missing, that requirement and
  `Check again`.

## How it behaves

- **Agent status** comes from Herdr's agent list for the session's terminal: working, blocked, done
  and idle use the theme colors of the same names for the session dot. A work whose session is
  **blocked** gets a 2px `blocked` left border, so it stands out as needing you. A session whose link
  is a guess, an issue id read only from a PR title or a first prompt, and a PR attached only by its
  branch are shown in `dim` with a trailing `?`.
- **Clicks:** the line 1 folds and unfolds a work; a session focuses its
  pane (`pane.focus`); an issue id or a PR opens its https URL; a spec or plan file opens in a tab
  named after the file that shows it as rendered Markdown (a second click selects that tab); the
  terminal icon opens a new tab with a terminal in the plan's worktree, named after the issue;
  the repository filter and `⋯` open popups; refresh fetches now.
- **Settings popup** (`⋯`): a Linear switch (off: no issue status, no issue ids), `Open files in
  Herdr` (off: files open in the editor), `Editor` (a command such as `zed` or `open -a "Zed Preview"`, run
  without a shell with the file as its last argument; empty or failing: `open`, the system's app), `Refresh now`, `Run doctor` (its report shows below).
- **Repository popup:** `All` and each tracked repository; the default is the repository of the
  focused terminal.
- **Live:** the panel watches the collector's data folder and redraws within a second of a hook
  event. Network reads (`gh`, `linear`) happen only while the panel is on screen: at most every 3
  minutes on a timer, at most once a minute when it comes into view, at once on refresh. Durations
  tick once a minute.
- **The viewer tab** has a header (file name, path in `dim`, `Open in editor`, which uses the Editor setting) and the file as
  selectable Markdown with HTML shown as text; it reloads when the file changes and says when the file
  is missing or larger than 1 MiB.

## Built from

- `mods/powertrack/`, `mod.json`: `{ "place": "none", "title": "Superpowers", "overlay": { "kind":
  "dialog", "width": 400, "height": 0.8 } }`. Placed by the person as a block in the side panel
  stack (`panel-body`) of their layout, plus a tab-bar button; README has both snippets.
- One mod, four kinds of copy, chosen by `props()`: the panel (no props); `pick: "repo" | "settings"`
  for the popups (`openOverlay({ mod: "powertrack", kind: "popup", width, height, props })`, each
  giving its size explicitly); `file: <path>` for the Markdown viewer (`tab.new { name, mod, props }`);
  `preview: {...}` for screenshots from a state file without running anything.
- Files: `main.js` (panel, refresh rules), `rows.js` (work, plan and task rows), `menus.js`
  (popups), `viewer.js`, `setup.js`, `view-model.js` (every display rule, pure), `powertrack.svg`,
  `refresh.svg`; icons from the shipped `workspace-chrome` mod.
- `herdr` functions: `exec` (runs `node`, and `open` for the system app), `readTextFile`,
  `writeTextFile`, `watchFolder`, `shared`/`setShared` (`powertrack.prefs`, `powertrack.request`,
  `powertrack.lastRefresh`, `powertrack.refreshing`, and `powertrack.byIssue` published for other mods:
  per issue id its stage, plan, tasks, PRs and terminal), `agents`, `panes`, `spaces`, `focused`,
  `layout`, `window`, `nextCommand` (the `powertrack.refresh` command), `openOverlay`/`closeOverlay`,
  `run` (`pane.focus`, `tab.new`, `tab.select`). `TextView.markdown` from `gpui-base`.
- The collector, `powertrack/cli.mjs`, a zero-dependency Node 20 program: `hook` (one Claude Code
  hook payload on stdin, appends a small record to `data/powertrack/events/<session>.jsonl`, never
  prints, always exits 0), `build` (scans repositories and worktrees with `git`, reads specs, plans and
  `.superpowers/sdd/*/progress.md` ledgers, keeps ledger snapshots, links everything and writes
  `data/powertrack/state.json`), `refresh` (adds `gh pr list` and `linear api`), `install` /
  `uninstall` (hooks in `~/.claude/settings.json` with a backup; `--conventions` for the block in
  `~/.claude/CLAUDE.md`), `doctor [--json]`.

## Watch out

- A popup copy sizes itself to its content, which collapses a scrolling list to nothing: give the
  menu box the popup's size.
- Several copies run at once (panel, overlay, popups, viewer tabs). Keep refresh limits and
  preferences in `shared()`, and let exactly one shown copy take a refresh request.
- A copy cannot tell whether it is on screen from its props alone: the panel copy is the block in
  `panel-body` and counts only while that stack shows it; others count while a powertrack pane is in
  the focused tab.
- Hooks must point at the installed copy's `cli.mjs`, never a clone, and must stay silent and exit 0
  even when Node or the file is gone.
- The ledger is free text an agent writes. A task record opens a line or a sentence: `Task 7: …`, `- Task 7: …`,
  `Tasks 1-16: complete`, the short form `T7 …`; a task named inside a sentence (`(Task 8 review, …)`) is not a
  record. `implementer DONE` means review is next; `BLOCKED` and `NEEDS_CONTEXT` mean blocked.
- The collector never fetches git; docs are compared with `origin/<default>` when it exists.
- An ended session must not take over the agent now in the same terminal: only a session's newest,
  unended link (under 12 hours) is joined with Herdr's agent.
- `readTextFile` stops at 1 MiB; `watchFolder` can be reclaimed, so retry and reload.
- Saving any file of the mod reloads it; replacing the folder alone does not.

## Done when

- `herdr-app check mods/powertrack` passes.
- With the hooks installed, starting a Claude Code session and invoking `superpowers:brainstorming`
  in a repository adds a work to the panel within seconds, with that session's chip.
- Writing a plan adds a plan row with `0/N`; the subagent-driven ledger moving updates the counter
  and the current task's state without a click.
- A pull request whose description holds the plan's path shows on that plan's row after a refresh.
- Clicking a session focuses its terminal; clicking a plan file opens one viewer tab, and clicking it
  again selects the same tab.
- Turning Linear off removes issue ids and statuses; the panel shows no network activity while hidden.
- `node mods/powertrack/powertrack/cli.mjs uninstall` removes exactly the hook entries `install` added.
