# Herdr PowerTrack — Superpowers Workflow Tracker for Claude Code

Real-time Superpowers workflow tracker for Claude Code in Herdr. Monitor parallel AI agents, specs, plans, task
progress, Linear issues and GitHub pull requests.

Website: https://koscoder.github.io/herdr-powertrack/

A Herdr side panel for the [Superpowers](https://github.com/obra/superpowers) workflow in Claude Code.
When you run several sessions at once, it shows which session works on which spec, plan, Linear issue
and pull request, at which stage, and how far each plan has got. It only watches: it never changes how
Superpowers works.

![powertrack](preview.png)

It works with Superpowers and with [herdrpowers](https://github.com/transparent-pegasus/herdrpowers).

powertrack is not part of Superpowers and is not affiliated with its authors.

## What you see

The panel lists your works: each spec with its Linear issue and status, its plans with their task
progress and pull requests, and the Claude Code sessions working on it. A dot shows each session's
state; click a session to go to its terminal. Click a spec or a plan to read it in a Herdr tab as
rendered Markdown (the tab follows the file as it changes). Cmd-click (Ctrl-click) a spec or plan path
that Claude Code prints in a terminal to open it the same way. The terminal icon on a plan row opens a
terminal in the plan's worktree. A spec that declares more plans than exist lists the missing ones.
Finished works fold into Recent. The header filters by repository, refreshes, and opens settings:
the Linear switch (issue status from the `linear` CLI; turn it off if you do not use Linear), Open
files in Herdr (off: specs and plans open in your editor), Editor (a command such as `zed` or `code`; empty: the
system's app), Refresh now, and Run doctor.

## Requirements

- [Herdr](https://herdr.dev), and Claude Code with the Superpowers or herdrpowers plugin.
- Node.js 20 or newer as `node` on the `PATH` Herdr sees, and `git`.
- Optional: `gh`, signed in, for pull requests; the [`linear` CLI](https://github.com/schpet/linear-cli),
  signed in, for issue status.

## How it works

A small collector, `powertrack`, ships inside the mod folder (`mods/powertrack/powertrack/`). Claude
Code hooks call it on a few events and it appends a short record per event; it reads the Superpowers
and herdrpowers files in your git repositories (specs, plans and the subagent-driven-development or
plan-driven-development ledgers), links them
with GitHub pull requests and Linear issues, and writes one `state.json` that the panel shows.

## What it runs and changes

The mod runs `node` (the collector), and the collector runs `git`, `gh` and `linear`. It reads the
spec, plan and ledger folders of your git repositories. `gh` and `linear` are asked only while the panel is
shown and past setup: by the timer at most every 3 minutes, when the panel comes into view at most
once a minute, and at once when you press refresh or change a setting; both are read-only. Outside its
data folder the mod changes nothing until you press a button: `Install hooks` edits
`~/.claude/settings.json`, and `Add` on the conventions row edits `~/.claude/CLAUDE.md`. Both keep a
timestamped backup.

## Install

1. Copy the mod into Herdr's mods folder:

   ```
   git clone https://github.com/koscoder/herdr-powertrack
   cp -R herdr-powertrack/mods/powertrack ~/.config/herdr-app/mods/
   ```

   Or ask the agent in Herdr to add `github.com/koscoder/herdr-powertrack`.
2. Add the block to the side panel stack. Herdr's own layouts are read-only, so clone `main` first
   (`herdr-app do layout.clone '{"name":"main","as":"my-main"}'`) and add a child to the
   `panel-body` stack of `layouts/my-main.json`, after `changes`:

   ```json
   { "id": "powertrack", "type": "block", "content": { "mod": "powertrack" } }
   ```

3. Add a button to the tab bar. Clone the `tabs` mod
   (`herdr-app do mod.clone '{"name":"tabs","as":"my-tabs"}'`), point the `tabs` block of
   `my-main` at it (`"content": { "mod": "my-tabs" }`), and in `mods/my-tabs/main.js` add
   `"powertrack"` to the `enabled` list and a button after Changes:

   ```js
   const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), "powertrack"];
   // ...
   .when(enabled.includes("powertrack"), el => el.child(panelButton("powertrack", "Superpowers", "mods/powertrack/powertrack.svg")))
   ```

   Without a button you can still show it: `herdr-app do layout.select --stack panel-body --child powertrack`
   and `herdr-app do layout.show --id panel`.
4. Open the panel and press `Install hooks`. The setup screen lists what the hooks record. The hook
   command points at the installed copy's `cli.mjs`.
5. Configure the doc folders (for the installing agent; skip if the user does not use herdrpowers).
   Look for a `## Herdrpowers Configuration` section in the `CLAUDE.md` or `AGENTS.md` of the user's
   repositories (ask the user which repositories if you do not know). Add the folder of
   `DESIGN_DOC_PATH_PATTERN` to `specDirs` and the folder of `PLAN_PATH_PATTERN` to `planDirs` in
   `settings.json` in the data folder (see "Where the data lives"). Use only folders with at least two
   segments and no placeholder (`YYYY`, `MM`, `DD`, `<...>`, `{...}`, `[...]`, `*`). Keep the other keys
   and the default folders in the lists. Then verify from inside each such repository:
   `node ~/.config/herdr-app/mods/powertrack/powertrack/cli.mjs doctor`. If it prints no `folders:`
   lines, there is nothing more to add.
6. Optionally press `Add` on the conventions row (or run `install --conventions`) to add the
   conventions block below to `~/.claude/CLAUDE.md`.

herdrpowers does not commit specs and plans. A finished work of that kind leaves the panel when its
worktree is removed, and gets no Recent entry.

To update, copy the new `mods/powertrack/` over the old one; your data stays in its own folder.

### Linking your work

The tracker links sessions, specs, plans and pull requests from what Superpowers already writes, plus
three habits it asks your agent for (the conventions block below): the plan's path in the pull
request description, a `Linear: <ISSUE-ID>` line in the spec, and a `Plans: <N>` line when a spec
ships as several plans. Without them it still works from files and branches, with fewer links.

A session joins the work whose spec, plan or ledger it last wrote, or else the work whose plan holds a pull
request it created. A file in the spec folder that another spec links to (a copy document next to its
spec, say) is shown as part of that spec, not as a work of its own, until it gets a plan or a session.

If you use Herdr's Linear mod, you can start a spec from an issue: in its settings add a play action
with the prompt `Design a spec for Linear issue $issueId ($title, $url) using brainstorming.` The new
session shows up in the panel under that issue as soon as it starts.

The mod can also open as a dialog (`mod.open {"name":"powertrack"}`). The mod command
`powertrack.refresh` (for a key binding, a palette entry or `herdr-app do powertrack.refresh`) does
what the refresh button does, once, in one shown copy.

## Remove

Run `node ~/.config/herdr-app/mods/powertrack/powertrack/cli.mjs uninstall` (removes the hooks and
the conventions block), take the block and the button out of your layout and tab bar, delete
`~/.config/herdr-app/mods/powertrack/`, and delete `~/.config/herdr-app/data/powertrack/` if you
want the history gone.

## Commands

Run them as `node ~/.config/herdr-app/mods/powertrack/powertrack/cli.mjs <command>`.

| Command | What it does |
|---|---|
| `hook` | Reads one Claude Code hook payload on stdin and appends a small record to the session log. Always exits 0, prints nothing, and starts a background build after recording an event. |
| `build` | Rebuilds `state.json` from the event logs and the repositories seen so far. No network. |
| `refresh [--repo <path>]...` | Fetches pull requests (`gh`) and issues (`linear`), then rebuilds. `--repo` adds a repository the hooks have not seen yet. |
| `install` | Adds the hooks to `~/.claude/settings.json`. |
| `install --conventions` | Adds the conventions block (below) to `~/.claude/CLAUDE.md`. |
| `uninstall` | Removes exactly the hook entries `install` added, and the conventions block. |
| `doctor` | Prints one line per check: data folder, installed hooks, events, last build, repositories, `gh`, `linear`. Always exits 0. A hook counts as installed only while the Node.js and `cli.mjs` paths it recorded exist; entries pointing at a missing one are reported. |
| `doctor --json` | The same checks as one JSON line: `data_dir`, `node`, `hooks` (`installed`, `broken`, `total`, `path`), `conventions`, `events`, `state`, `repos`, `folders`, `gh`, `linear`. Runs no `gh`, `linear` or `git fetch`; it reports the last fetch results from the cache. |

`install` keeps every other setting and hook as it is, writes a timestamped backup
(`settings.json.powertrack-<YYYYMMDD-HHMMSS>.bak`) next to the file before changing it, and does
nothing when the hooks are already current. It refuses a settings file that is not valid JSON,
and a `node` or `cli.mjs` path that contains a quote, backslash, `$` or backtick. If the mod folder or
Node later disappears or crashes, the installed hooks quietly exit 0 with no output.

Set `POWERTRACK_CLAUDE_SETTINGS` to use another settings file than `~/.claude/settings.json`.

### Conventions block

`install --conventions` appends this block to `~/.claude/CLAUDE.md` (set `POWERTRACK_CLAUDE_MD` to use
another file). It creates the file when missing, replaces an older copy of the block in place, writes a
timestamped backup (`CLAUDE.md.powertrack-<YYYYMMDD-HHMMSS>.bak`) only when it changes something, and
writes through a symbolic link. The conventions let the tracker link specs, issues and pull requests.

```
<!-- powertrack:conventions:start -->
## Superpowers tracker conventions

- Put the path of the plan file a pull request implements in the pull request description.
- If the work has a Linear issue: add a line `Linear: <ISSUE-ID>` right under the spec's title, and put the issue ID in the pull request title.
- If the spec will be delivered as several plans: add a line `Plans: <N>` right under the spec's title, and list the plans as a numbered list under a `## Delivery` heading.
<!-- powertrack:conventions:end -->
```

With a `Plans: <N>` line the panel counts "Plan 1 of N" and lists the plans nobody has written yet,
named after the `## Delivery` list when it has exactly N items. Without the line it counts the plan files.

### Tracked repositories

A repository is tracked when it has a spec, plan or ledger, an existing ledger folder (`.superpowers/sdd` or `.herdrpowers/pdd`), a `docs/superpowers` folder, a configured
spec or plan folder, stored snapshots, or a live brainstorming session (no `end` event, last event under 12 hours old). A live
brainstorm shows up as a provisional work before any spec exists; once its session ends without a spec, the row goes away.

## Where the data lives

`$HERDR_APP_HOME/data/powertrack/`, by default `~/.config/herdr-app/data/powertrack/`.
`POWERTRACK_DATA` overrides the folder.

- `events/<session>.jsonl`: one line per recorded event
- `state.json`: the result, written atomically. Besides the works it lists `pending_issue_ids`: issue ids
  seen only in a PR title or a first prompt, not yet confirmed by Linear, which the next `refresh` checks.
- `cache.json`: last `gh` and `linear` answers, including the ids Linear reported unknown (not asked again for 24 hours)
- `plans/`: ledger snapshots, kept after Superpowers deletes a ledger so a finished plan keeps its task progress.
  A snapshot also keeps the commit its worktree was at: once the ledger is deleted and that commit is in the
  base ref, the plan counts as merged, with or without a pull request.
- `settings.json`: optional overrides (`linear`, `days.main`, `days.active`, `days.recent`, `quietHours`,
  `specDirs`, `planDirs`)

`specDirs` and `planDirs` are lists of folders, relative to each repository root. The defaults are
`["docs/superpowers/specs"]` and `["docs/superpowers/plans"]`. A key you set replaces its default
entirely, so keep the default in the list if you still want it. Docs are the `.md` files directly inside
a folder, not in subfolders. A folder in both lists counts as a spec folder. Empty, absolute and `..`
entries are dropped. Use folders at least two levels deep, such as `docs/herdrpowers/specs`. Example:

```json
{ "specDirs": ["docs/superpowers/specs", "docs/herdrpowers/specs"],
  "planDirs": ["docs/superpowers/plans", "docs/herdrpowers/plans"] }
```

`doctor` reads the `## Herdrpowers Configuration` section of a repository's `CLAUDE.md` or `AGENTS.md`.
When its `DESIGN_DOC_PATH_PATTERN` or `PLAN_PATH_PATTERN` names a folder PowerTrack does not track, it
prints the key to add it to. It reports folders with placeholders or only one level deep as not tracked, with the reason, and warns about
a folder in both lists or in the wrong list.

Defaults: 30 days of default-branch history, 14 days of activity, 7 days in Recent, and 24 hours of
quiet before a work without an issue, whose plans are all merged, counts as done (the last plan is
merged; earlier ones are merged or left no trace).

Only repositories with specs, plans or ledgers in the tracked folders (or a `docs/superpowers` folder,
or stored snapshots) are tracked. Docs are compared against `origin/<default branch>` when it exists, else the
local branch; the collector never runs `git fetch`.

## What the hook records

Per event, always: the time, the session id, the working directory, and the Herdr terminal id
(`HC_TERMINAL_ID`). On top of that:

- `SessionStart`, `SessionEnd`, `Stop`: the event name only.
- `UserPromptSubmit`: only the Linear issue ids (like `ABC-123`) found in the prompt, and only when there are any.
- `PreToolUse` for the `Skill` tool: the name of a `superpowers:` or `herdrpowers:` skill.
- `PostToolUse` for `Write`, `Edit`, `Read`: the file path and read or write, only for files in your spec and plan folders (`specDirs` and `planDirs`, by default `docs/superpowers/specs` and `docs/superpowers/plans`) or under `.superpowers/sdd` or `.herdrpowers/pdd`.
- `PostToolUse` for `Bash`: when the command contains `gh pr create` and its output holds a pull request URL: the URL, the number, the `--head` branch, and issue ids from the `--title`. Otherwise, when the command writes a file in the folders above through `>`, `>>` or `tee` (an agent writing a spec with a heredoc, say): that file path, as a write.
- `PostToolUse` for Linear MCP tools (`save_issue`, `save_comment`, `get_issue`): whether it created, updated or read, and the issue ids.

`install` registers `PostToolUse` with the matcher `Write|Edit|Read|Bash|mcp__.*[Ll]inear.*`, so tools
of other MCP servers never start the hook.

## What the hook never records

- Prompt text, assistant text, or any message content.
- File contents, diffs, or tool arguments and results (beyond the fields listed above).
- Paths of files outside the spec, plan and ledger folders, the text of any command, or any other tool's activity.

Events that do not match the list above are dropped without a trace. Nothing leaves your machine
except the read-only `gh pr list` and `linear api` calls made by `refresh`.
