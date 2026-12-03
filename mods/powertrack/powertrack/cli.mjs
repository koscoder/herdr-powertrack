#!/usr/bin/env node
import { fileURLToPath } from "node:url";

const COMMANDS = ["hook", "build", "refresh", "install", "uninstall", "doctor"];
const MAX_STDIN = 1024 * 1024;

// Reads stdin, keeping at most MAX_STDIN bytes. Returns null when the input was larger (the rest is discarded).
async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size <= MAX_STDIN) chunks.push(chunk);
  }
  return size > MAX_STDIN ? null : Buffer.concat(chunks).toString("utf8");
}

// Records one hook event. Never throws, never prints: a hook must not disturb the Claude Code session.
async function hook() {
  try {
    const raw = await readStdin();
    if (!raw) return 0;
    const { reduceEvent } = await import("./hook.mjs");
    const { appendEvent } = await import("./events.mjs");
    const record = reduceEvent(JSON.parse(raw), process.env, new Date());
    if (record) {
      appendEvent(process.env, record);
      if (process.env.POWERTRACK_NO_BUILD !== "1") {
        const { spawnBuild } = await import("./build.mjs");
        spawnBuild(process.env);
      }
    }
  } catch { /* swallowed on purpose */ }
  return 0;
}

// `build` and `refresh`: one line on stdout. A busy lock queues a rebuild with the running process.
async function buildCommand(command, args) {
  const { runBuild, runRefresh, runLocked } = await import("./build.mjs");
  let state;
  if (command === "build") {
    state = runLocked(process.env, () => runBuild(process.env, { now: new Date() }));
  } else {
    const repos = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "--repo" && args[i + 1]) repos.push(args[++i]);
      else if (args[i].startsWith("--repo=")) repos.push(args[i].slice("--repo=".length));
      else {
        process.stderr.write("usage: powertrack refresh [--repo <path>]...\n");
        return 2;
      }
    }
    const waitMs = Number(process.env.POWERTRACK_LOCK_WAIT_MS);
    state = runRefresh(process.env, { repos, now: new Date(), ...(Number.isFinite(waitMs) && process.env.POWERTRACK_LOCK_WAIT_MS ? { waitMs } : {}) });
    if (!state) {
      process.stderr.write("powertrack: refresh gave up, the build lock stayed busy\n");
      return 1;
    }
  }
  process.stdout.write(state ? `built ${state.works.length} works\n` : "build already running, queued another\n");
  return 0;
}

// `install` and `uninstall` edit Claude Code's settings.json (POWERTRACK_CLAUDE_SETTINGS overrides the path).
// `install --conventions` edits only CLAUDE.md (POWERTRACK_CLAUDE_MD); `uninstall` removes hooks and block.
async function settingsCommand(command, args) {
  const { claudeSettingsPath } = await import("./doctor.mjs");
  const { claudeMdPath, installHooks, uninstallHooks, installConventions, uninstallConventions } = await import("./install.mjs");
  const settingsPath = claudeSettingsPath(process.env);
  const mdPath = claudeMdPath(process.env);
  if (command === "install" && args.includes("--conventions")) {
    const r = installConventions(mdPath); // a damaged block throws; main() prints it and exits 1
    process.stdout.write(r.changed ? `conventions added to ${mdPath}${r.backup ? `, backup ${r.backup}` : ""}\n` : "conventions already installed\n");
  } else if (command === "install") {
    const r = installHooks(settingsPath, fileURLToPath(import.meta.url));
    process.stdout.write(r.changed ? `hooks installed in ${settingsPath}${r.backup ? `, backup ${r.backup}` : ""}\n` : "hooks already installed\n");
  } else {
    const r = uninstallHooks(settingsPath);
    process.stdout.write(r.changed ? `hooks removed from ${settingsPath}\n` : "no powertrack hooks found\n");
    try {
      const c = uninstallConventions(mdPath);
      process.stdout.write(c.changed ? `conventions removed from ${mdPath}\n` : "no powertrack conventions found\n");
    } catch (err) {
      process.stderr.write(`powertrack: ${err.message}\n`);
      return 1;
    }
  }
  return 0;
}

async function main(argv) {
  const command = argv[0];
  if (!COMMANDS.includes(command)) {
    process.stderr.write(`usage: powertrack <command>\ncommands: ${COMMANDS.join(", ")}\n`);
    return 2;
  }
  // Command modules are imported lazily, inside their branch, so `hook` loads only what it needs.
  switch (command) {
    case "hook":
      return hook();
    case "build":
    case "refresh":
      return buildCommand(command, argv.slice(1));
    case "install":
    case "uninstall":
      return settingsCommand(command, argv.slice(1));
    case "doctor": {
      const { doctorLines, doctorJson } = await import("./doctor.mjs");
      process.stdout.write(argv.includes("--json") ? JSON.stringify(doctorJson(process.env)) + "\n" : doctorLines(process.env).join("\n") + "\n");
      return 0;
    }
  }
}

process.exitCode = await main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`powertrack: ${err?.message ?? err}\n`);
  return 1;
});
