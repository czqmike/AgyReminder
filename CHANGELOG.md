# Changelog

All notable changes to **AgyReminder (Taskbar Reminder)** are documented in this file.

## [1.0.1] - 2026-12-16

### Added

- Windows system tray icon (`NotifyIcon`) with one-click left-click clear and right-click quick settings menu (style, mode, clear rules, floating pill toggle & corner).
- Antigravity window corner floating liquid-glass clear pill (`ClearPillForm`), visible only while unread > 0 and Antigravity is focused, with non-activating click-to-clear and hover feedback.
- Optional **UIAccess zero-flicker mode** (`cli.mjs uiaccess install|status|uninstall`) with Named Pipe IPC (`--pipe`), runtime `TokenUIAccess` detection, UIPI-safe tray message filtering, and automatic fallback to portable mode.
- Anti-flicker improvements for portable mode: event-driven `SetWinEventHook` focus/fullscreen tracking, optimistic focus-clear in `window-focus` mode, dirty-checked overlay/tray updates, UIA transient-miss grace period, and removal of spurious `SetOverlayIcon` calls in `top-right` mode.

### Privacy

- Replaced raw hook arguments, identifiers and saved titles with SHA-256 digests. Removed paths and free-form content from logs and CLI diagnostics.
- Added automatic queue cleanup and legacy snapshot migration. Added `purge` for removing local runtime history while retaining settings.
- Suspended window, summary and notification monitoring while disabled.

## [1.0.0] - 2026-12-16

### Added

- Native Antigravity plugin (`taskbar-reminder`) bundling lifecycle hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `Stop`), `/taskbar-reminder` control skill, and CLI.
- Windows 10/11 multi-monitor top-right taskbar badge renderer (`BadgeHost.cs`, auto-compiled via built-in `.NET Framework 4.x`) supporting both pinned and unpinned Antigravity taskbar icons, Per-Monitor DPI V2, click-through transparency, and automatic hiding during fullscreen apps.
- Four switchable badge styles (`accent` default Codex-inspired translucent blue glass with configurable `badgeOpacity: 0.5`, `fluent`, `minimal`, `classic`) plus switchable `native-overlay` (`ITaskbarList4.SetOverlayIcon`) mode.
- Combined monitoring of permission prompts (`wpndatabase.db` correlated with `PreToolUse`/`PostToolUse`), interactive prompts (`ask_question` and `ArtifactMetadata.RequestFeedback`), and task completions (`Stop` hook + finish toast deduplication), ignoring subagents and `USER_CANCELED`.
- Per-conversation auto-clear (`active-conversation`) matching truncated Antigravity window titles against `conversation_summaries.db`, plus optional `window-focus` clear mode and unread state restoration across watcher restarts.
