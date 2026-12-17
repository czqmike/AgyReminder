# AgyReminder (Taskbar Reminder)

> Inspired by [CodexReminder](https://github.com/czqmike/CodexReminder). Local-only Antigravity plugin for Windows 10/11 with zero external npm dependencies.

Displays a translucent glass numeric badge on the **top-right corner** of the Antigravity taskbar icon whenever a background conversation requests permission, asks a question / review feedback, or finishes a task — and automatically clears each conversation's count as soon as you view it, send a new message, or resolve its prompt.

[中文说明](#中文说明)

## Screenshots

### Taskbar badge progression (real capture)

![Real Windows 11 taskbar capture showing the Antigravity icon progressing from idle with no badge to 1, 3, and 12 unread in top-right accent mode](assets/taskbar-badge-flow.png)

*Real Windows 11 24H2 dark taskbar captures at 125% DPI (enlarged 2×), cropped tightly to the `Antigravity` icon using local `test` / `clear` counts. Shown in default `top-right` mode with UIAccess enabled and `accent` style (`badgeOpacity: 0.5`). No user data or other applications are included.*

### Badge styles and rendering modes (real capture)

![Real Windows 11 taskbar capture comparing accent, fluent, minimal, and classic top-right styles alongside native-overlay SetOverlayIcon at unread count 3](assets/taskbar-badge-styles.png)

*Real Windows 11 24H2 dark taskbar captures at 125% DPI (enlarged 2×) at unread count `3` (`badgeColor: #4285F4`, `badgeOpacity: 0.5`). `native-overlay` (`ITaskbarList4.SetOverlayIcon`) is captured with `accent` style; its exact position, size, and alpha compositing are controlled by Windows (rendered over the upper-right of the icon on Windows 11 24H2).*

### System tray icon and floating clear pill (renderer output)

![Direct BadgeHost.exe --render-preview output showing system tray icons for idle, 3, and 12 unread and the floating glass clear pill in normal, hover, and 99+ states](assets/controls-preview.png)

*Rendered directly at 1:1 by `BadgeHost.exe --render-preview` on a blank dark canvas and framed with a title header (not a live desktop capture, to avoid exposing unrelated tray icons or chat content). Generated under a `zh-CN` UI locale (`清除`); non-Chinese locales show `Clear`.*

## Features

- **Permission prompts, user questions, and task completions**:
  - Tracks permission prompts (commands, outside-workspace files, browser/MCP approvals) from Windows' local `wpndatabase.db` correlated with `PreToolUse` / `PostToolUse` hooks.
  - Tracks `ask_question` and artifact review (`ArtifactMetadata.RequestFeedback`) immediately via `PreToolUse`.
  - Tracks completed turns via `Stop` hooks + finish notifications with cross-source deduplication.
  - Ignores subagent turns, non-idle/error stops, and `USER_CANCELED` stops.
- **True top-right glass badge (works on pinned & unpinned Windows 11 taskbar icons)**:
  - Default `top-right` mode locates the `Antigravity` button across primary and secondary taskbars (`Shell_TrayWnd` + `Shell_SecondaryTrayWnd`) via Windows UI Automation and renders a 4× supersampled, Per-Monitor DPI-aware, click-through translucent badge nested on the icon's top-right shoulder. Auto-hides over fullscreen apps.
  - Optional **UIAccess mode** (`node scripts/cli.mjs uiaccess install`): installs a locally signed `uiAccess="true"` `BadgeHost.exe` into `%ProgramFiles%\AgyReminder\` so the badge renders in Windows' `ZBID_UIACCESS` Z-order band above `Shell_TrayWnd`, eliminating window-switch Z-order flicker. **Security note**: enabling this mode requires a one-time UAC prompt and installs a non-exportable, 2-year local self-signed code-signing certificate into the machine-level `LocalMachine\Root` and `LocalMachine\TrustedPublisher` stores (tracked by thumbprint in `install-meta.json` and fully removed on `uiaccess uninstall`). If not installed, or if signature/hash checks fail, the plugin falls back to portable mode automatically.
  - Default `accent` style uses a Codex-inspired translucent sky-blue liquid-glass finish (`badgeOpacity: 0.5`), with `fluent`, `minimal`, and `classic` styles (tinted by `badgeColor`) and `native-overlay` (`ITaskbarList4.SetOverlayIcon`) mode also available.
- **One-click clear controls (System Tray + Floating Window Pill)**:
  - **Windows System Tray icon**: Always-available liquid-glass icon in the notification area showing current unread count; **single left-click clears all unread reminders**, right-click opens quick controls for style, mode, clear rules, and floating pill position.
  - **Floating Glass Clear Pill**: When unread > 0 and Antigravity is focused, displays a sleek non-activating glass pill (`3 清除 ×` / `3 Clear ×`) in the corner of the Antigravity window (`bottom-right` by default); click once to clear all reminders immediately and auto-hide.
- **Auto-clear on window focus** (`window-focus` default):
  - Already-visible events while Antigravity is focused are never counted.
  - Switching back to the Antigravity window immediately clears the taskbar badge, tray icon count, and floating pill automatically without needing manual clicks.
  - Optional `active-conversation` mode clears only the conversation whose title matches the active tab while keeping other unread conversations visible.
  - Approving/completing a pending tool (`PostToolUse`) or sending a new prompt (`PreInvocation`) also clears the corresponding item immediately.
  - Restores recent unread counts on watcher restart. Closing Antigravity or disabling the plugin globally stops the watcher. Setting `enabled=false` locally suspends monitoring until re-enabled.

## Repository Layout

```text
AgyReminder/
├── plugin.json                        # Antigravity plugin manifest
├── hooks.json                         # Lifecycle hooks (SessionStart/PreInvocation/PreToolUse/PostToolUse/Stop)
├── assets/
│   ├── logo.svg                       # Plugin icon
│   ├── taskbar-badge-flow.png         # Real Win11 taskbar progression capture
│   ├── taskbar-badge-styles.png       # Real Win11 styles & native-overlay comparison
│   └── controls-preview.png           # Tray icon & floating pill output (--render-preview)
├── skills/taskbar-reminder/SKILL.md   # /taskbar-reminder chat skill
├── scripts/
│   ├── cli.mjs                        # Management CLI (status, test, clear, config, probe, install-global)
│   ├── hook.mjs                       # Fast fail-open hook entrypoint (PreToolUse always returns allow)
│   ├── watcher.mjs                    # Single-instance background daemon
│   ├── native/
│   │   ├── BadgeHost.cs               # .NET 4.x native Windows overlay & focus host (auto-compiled on first run)
│   │   ├── BadgeHost.uiaccess.manifest # Optional Windows UIAccess manifest (ZBID_UIACCESS zero-flicker band)
│   │   └── install-uiaccess.ps1       # Optional one-click elevated installer/uninstaller for Program Files + local cert
│   └── lib/                           # Config, state machine, SQLite monitors, paths, stdio/pipe bridge
└── test/                              # Zero-dependency node:test unit tests
```

## Quick Start

```powershell
# Run tests and strict Antigravity plugin validation
npm test
npm run validate

# Install globally into ~/.gemini/config/plugins/taskbar-reminder
npm run install:global

# Test the badge live
npm run test:badge
npm run clear

# Optional: enable zero-flicker top-right UIAccess mode (one-time UAC prompt)
node scripts/cli.mjs uiaccess install
node scripts/cli.mjs uiaccess status
# Reversible anytime:
node scripts/cli.mjs uiaccess uninstall
```

Inside Antigravity chat, you can also invoke `/taskbar-reminder` to test, clear, inspect status, or adjust settings.

## Configuration

Stored in `%USERPROFILE%\.gemini\antigravity\plugin_data\taskbar-reminder\config.json` and hot-reloaded without restarting Antigravity:

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Enable or disable reminder tracking and badge rendering |
| `badgeMode` | `"top-right"` | `"top-right"` (UIA top-right overlay, supports pinned Win11 icons) or `"native-overlay"` (`ITaskbarList4.SetOverlayIcon`, placement controlled by Windows) |
| `badgeStyle` | `"accent"` | `"accent"` (translucent sky-blue glass), `"fluent"` (`badgeColor` gradient with a theme-aware cutout halo), `"minimal"` (borderless matte `badgeColor` pill), or `"classic"` (`badgeColor` fill with a thin white ring) |
| `badgeOpacity` | `0.5` | Glass translucency (`0.3`–`1.0`) for `accent` style |
| `showTrayIcon` | `true` | Show Windows system tray icon (left-click clears all, right-click opens menu) |
| `showFloatingPill` | `true` | Show clickable translucent clear pill in the Antigravity window corner when unread > 0 |
| `floatingPillCorner` | `"bottom-right"` | Floating pill corner: `"bottom-right"`, `"top-right"`, or `"bottom-left"` |
| `clearMode` | `"window-focus"` | `"window-focus"` (default: clear all badges as soon as you switch to Antigravity) or `"active-conversation"` (clear per conversation) |
| `maxTaskbarCount` | `99` | Largest number shown before `+` (e.g. `99+`) |
| `badgeColor` | `"#4285F4"` | Hex badge color (used by `fluent` / `minimal` / `classic`) |
| `pollIntervalMs` | `500` | Polling interval in ms (`200`–`10000`) |
| `countTaskComplete` | `true` | Count finished tasks |
| `countPermissionRequest` | `true` | Count permission prompts |
| `countUserQuestion` | `true` | Count `ask_question` and artifact review prompts |
| `ignoreSubagents` | `true` | Ignore subagent completion events |

## Privacy & Local Operation

| Area | Behavior |
| --- | --- |
| Local reads | The watcher uses read-only access to Antigravity handlers in Windows `wpndatabase.db` and recent rows from `conversation_summaries.db`. It uses titles in memory for focus matching. |
| Hook queue | Entries contain event type, time, numeric flags, hashed conversation and tool IDs, and salted SHA-256 fingerprints of the selected argument for permission matching. No literal commands, paths, URLs, tool names, file contents or results. The watcher removes consumed batches. |
| State and diagnostics | `state.json` stores counts, hashed identifiers and title digests for recovery. Snapshots older than 12 hours are skipped on restart. The session log records operational events and rotates at 512 KiB. `status` shows aggregate counts, settings and watcher health. |
| Location | Config, compiled host and runtime files live under `~/.gemini/antigravity/plugin_data/taskbar-reminder/` or `PLUGIN_DATA`. Use a dedicated per-user directory. |
| Network | No telemetry or outbound network requests. |

Digests can still be linked or guessed. Keep the data directory private. A new watcher replaces the old log, processes the legacy queue and rewrites the snapshot without plain text. Files from an installation that has not restarted may still contain earlier data.

- `npm run clear` clears unread badges, keeping diagnostic history.
- `npm run purge` stops the watcher and deletes the event and control queues, snapshot, watcher metadata, associated temporary files and log. It keeps settings, binaries and source databases. The next enabled hook can start a new watcher. Set `enabled` to `false` before purging to keep monitoring off.

---

# 中文说明

> 表现与交互参考 [CodexReminder](https://github.com/czqmike/CodexReminder)，全程本地运行、零外部 npm 依赖。

当 Antigravity 后台会话**请求权限**、**提问 / 等待反馈**或**完成任务**时，在 Windows 10/11 任务栏 `Antigravity` 图标**右上角**显示半透明玻璃数字角标；切回对应会话、发送新消息或审批完权限后自动精准清除该会话的计数。

## 实机截图

### 任务栏角标变化（实机截取）

![Windows 11 任务栏实机截图：Antigravity 图标依次显示无角标、1、3、12 未读](assets/taskbar-badge-flow.png)

*以上为 Windows 11 24H2 深色任务栏（125% DPI）实机截取并紧贴 `Antigravity` 图标裁剪后的 2× 放大图，使用本地 `test` / `clear` 测试计数；采用默认 `top-right` 模式（已启用 UIAccess）与 `accent` 样式（`badgeOpacity: 0.5`），不含其他应用或任何个人数据。*

### 样式与渲染模式对比（实机截取）

![Windows 11 任务栏实机截图：未读数为 3 时对比 accent、fluent、minimal、classic 四种右上角样式与 native-overlay 模式](assets/taskbar-badge-styles.png)

*未读数为 `3`、配置 `badgeColor: #4285F4`、`badgeOpacity: 0.5` 下的 Windows 11 24H2（125% DPI）实机截取（2× 放大）。最右侧 `native-overlay`（`ITaskbarList4.SetOverlayIcon`）同样使用 `accent` 样式，其具体位置、尺寸与透明合成由 Windows 系统控制（在 Windows 11 24H2 上显示于图标右上方）。*

### 托盘图标与悬浮清除胶囊（渲染器直出）

![BadgeHost.exe --render-preview 直出预览：托盘空闲、3、12 图标与悬浮玻璃清除胶囊的默认、悬停及 99+ 状态](assets/controls-preview.png)

*由 `BadgeHost.exe --render-preview` 在纯色深底上 1:1 直接渲染输出并添加标题外框（非实机桌面截图，以避免露出无关托盘图标或聊天内容）。在中文系统界面语言下显示 `清除`，非中文环境下显示 `Clear`。*

## 特性概览

- **请求权限 + 提问 + 完成任务全覆盖**：联合 Antigravity 生命周期 Hooks 与 Windows 本地通知库（`wpndatabase.db`）并自动跨源去重；自动关联权限弹窗对应的根会话，审批完（`PostToolUse`）立即消标；忽略子代理与手动取消。
- **真正位于右上角的通透玻璃角标（支持已固定 Win11 任务栏图标）**：默认 `top-right` + `accent`（透明度 `0.5`）参考 Codex 多层玻璃透明度方案，支持双屏/多屏与 Per-Monitor DPI V2，全屏应用自动隐藏；提供可选的 **UIAccess 高层级无闪动模式**（`node scripts/cli.mjs uiaccess install`，将本机签名的 `BadgeHost.exe` 安装到 `%ProgramFiles%\AgyReminder`，运行在比任务栏更高的系统 `ZBID_UIACCESS` 层级以消除切窗与点击任务栏造成的 Z-order 闪动；**安全提示**：该模式会通过一次 UAC 提权创建有效期 2 年、私钥不可导出的本机自签名代码签名证书，并将其公钥写入计算机级 `LocalMachine\Root` 与 `LocalMachine\TrustedPublisher`，所有权按指纹记录在 `install-meta.json`，执行 `uiaccess uninstall` 可完整移除目录、证书与私钥；未安装或校验失败时自动回退便携模式）；也可一键切换 `fluent` / `minimal` / `classic` 或原生 `native-overlay`（`SetOverlayIcon`）。
- **双入口一键清除提醒（右下角托盘 + 窗口悬浮玻璃胶囊）**：
  - **Windows 右下角托盘图标**：常驻显示当前未读数，**左键单击一键清零**，右键菜单可直接切换样式、显示位置、清零策略与悬浮按钮角落。
  - **窗口内悬浮玻璃清除胶囊**：当有未读提醒且 Antigravity 在前台时，在窗口右下角（可切右上角/左下角）浮现极简液态玻璃胶囊（如 `3 清除 ×`），点一下立刻清零并自动隐藏，不抢窗口焦点。
- **切回窗口自动全清（默认 `window-focus`）**：切回 Antigravity 窗口即自动清除任务栏角标、托盘数字与悬浮胶囊，正常情况无需手动点；也可按需切到 `active-conversation`（按会话逐个清零）。

## 隐私与数据清理

- 监听器只读访问 Windows 通知库中的 Antigravity 相关通知和最近的会话摘要。会话及窗口标题只在内存中用于匹配。没有遥测或网络上传。
- Hook 队列只记录事件类型、时间、必要的数值或标记、会话和工具 ID 的摘要，以及用于匹配权限通知的加盐 SHA-256 摘要。命令、路径、URL、工具名称、文件正文和工具结果不以原文写入。监听器处理完一批事件后删除该批文件。
- `state.json` 保存计数、标识和标题的摘要。重启时跳过超过 12 小时的快照。每次启动重新记录运行日志，超过 512 KiB 时轮转。`status` 只输出汇总计数、配置与运行状态。
- 数据默认位于 `~/.gemini/antigravity/plugin_data/taskbar-reminder/`，也可用 `PLUGIN_DATA` 指定个人专用目录。摘要仍可能被关联或猜测，请勿公开整个目录。
- 新版监听器启动后会替换旧日志、处理旧队列并改写快照。尚未重启的旧安装可能仍有明文数据。将本地配置 `enabled` 设为 `false` 会暂停窗口、通知和摘要采集，重新启用后跳过停用期间的通知。

`npm run clear` 仅清零未读角标，保留诊断历史。`npm run purge` 会停止监听器，删除事件和控制队列、快照、监听器元数据、相关临时文件及日志，保留配置、已编译程序和源数据库。后续启用的 Hook 会重新启动监听器。如需持续停用，先运行 `node scripts/cli.mjs config set enabled false`，再执行清理。

## 开发、安装与常用命令

```powershell
# 运行单元测试与插件严格校验
npm test
npm run validate

# 安装/同步到全局插件目录（~/.gemini/config/plugins/taskbar-reminder）
npm run install:global

# 查看状态 / 探测多屏任务栏 / 挂测与清零
node scripts/cli.mjs status
node scripts/cli.mjs probe
node scripts/cli.mjs test 1
node scripts/cli.mjs clear

# 可选：开启 / 查看 / 卸载 UIAccess 右上角彻底零闪动模式（安装与卸载需一次 UAC 授权）
node scripts/cli.mjs uiaccess install
node scripts/cli.mjs uiaccess status
node scripts/cli.mjs uiaccess uninstall

# 热修改样式、透明度、渲染模式或清零策略
node scripts/cli.mjs config set badgeStyle accent
node scripts/cli.mjs config set badgeOpacity 0.5
node scripts/cli.mjs config set badgeMode top-right
node scripts/cli.mjs config set clearMode window-focus
```

> 提示：为确保命令执行、越界文件与浏览器等权限请求都能即时触发角标，建议保持 Antigravity 的 **Settings -> Notifications** 开启（即使系统开启勿扰/专注助手不弹横幅，通知仍会记录在本地 `wpndatabase.db` 中）。
