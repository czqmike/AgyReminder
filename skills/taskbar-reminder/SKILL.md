---
name: taskbar-reminder
description: >-
  Control, test, diagnose, and configure the Windows taskbar numeric badge
  reminder (top-right overlay or native SetOverlayIcon). Use when the user
  wants to test the taskbar badge, clear unread counts, check reminder status,
  switch badge display mode, or change auto-clear rules.
---

# Taskbar Reminder Control

Use this skill to manage the `taskbar-reminder` plugin on Windows.

## Locate the CLI

The plugin CLI lives at `scripts/cli.mjs` inside the plugin directory (check `~/.gemini/config/plugins/taskbar-reminder/scripts/cli.mjs` first, or `./scripts/cli.mjs` if working inside the source repository).

## Common Operations

Run the matching command with `node`:

- **Inspect live status, unread counts, and config**:
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" status
  ```
- **Test taskbar badge (adds 1 or N test unread items)**:
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" test 1
  ```
- **Clear all unread counts and remove badge**:
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" clear
  ```
- **Purge local reminder history** only when the user asks to delete runtime history. This stops the watcher, removes unread state, queues and logs, and keeps settings and compiled binaries. For a badge reset, use `clear`.
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" purge
  ```
- **Switch badge visual style** (`accent` default translucent sky-blue liquid glass, `fluent` `badgeColor` gradient with a theme-aware cutout halo, `minimal` borderless matte `badgeColor` pill, `classic` `badgeColor` fill with a thin white ring):
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set badgeStyle accent
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set badgeStyle fluent
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set badgeStyle minimal
  ```
- **Switch badge rendering mode** (`top-right` default vs `native-overlay` `ITaskbarList4.SetOverlayIcon`, placement controlled by Windows):
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set badgeMode top-right
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set badgeMode native-overlay
  ```
- **Switch auto-clear rule** (`window-focus` default vs `active-conversation`):
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set clearMode window-focus
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" config set clearMode active-conversation
  ```
- **Other config options**:
  - `enabled` (`true` | `false`)
  - `badgeOpacity` (`0.3`..`1.0`, default `0.5` — glass translucency for `accent` style)
  - `showTrayIcon` (`true` | `false`, default `true` — Windows notification area icon; left-click clears all)
  - `showFloatingPill` (`true` | `false`, default `true` — floating corner glass clear pill while unread > 0)
  - `floatingPillCorner` (`bottom-right` | `top-right` | `bottom-left`, default `bottom-right`)
  - `maxTaskbarCount` (`1`..`999`, default `99`)
  - `pollIntervalMs` (`200`..`10000`, default `500`)
  - `badgeColor` (`#RRGGBB`, default `#4285F4`)
  - `countTaskComplete` (`true` | `false`)
  - `countPermissionRequest` (`true` | `false`)
  - `countUserQuestion` (`true` | `false`)
  - `ignoreSubagents` (`true` | `false`)
- **Manage zero-flicker top-right UIAccess mode** (optional one-time UAC installs locally signed `BadgeHost.exe` to `%ProgramFiles%\AgyReminder` so the badge renders in `ZBID_UIACCESS` strictly above `Shell_TrayWnd`):
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" uiaccess status
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" uiaccess install
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" uiaccess uninstall
  ```
- **Probe Windows taskbar COM & multi-monitor UIA button detection**:
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" probe
  ```
- **Restart or stop the background watcher**:
  ```powershell
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" restart
  node "$env:USERPROFILE\.gemini\config\plugins\taskbar-reminder\scripts\cli.mjs" stop
  ```

After running a command, summarize the resulting badge count, active mode, and any detected issues concisely for the user.
