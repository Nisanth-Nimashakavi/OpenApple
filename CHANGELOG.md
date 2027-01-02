# Changelog

## 0.4.2 — 2027-01-02

- Claude Code and Codex ask for an apple on their own when they finish real work that went well. For Codex, `openapple setup` adds a short, marked section to `~/.codex/AGENTS.md`; `openapple uninstall codex` removes it. Run `openapple setup` again after upgrading.

## 0.4.1 — 2026-12-31

- macOS works in Terminal and iTerm2. In 0.4.0 it could not find or feed chats there.
- On macOS, OpenApple says which permission is missing and where to turn it on, and the apple works over full-screen apps and in every Space.
- Error messages can be read and closed while an apple is on the cursor. The apple used to cover them and take the click, which on Linux could award it; on macOS the whole app froze; on Windows the message was invisible when OpenApple was started with `openapple`.
- Looking for a chat no longer slows down with every open window. With about 25 windows on macOS it took eight seconds.
- On Linux and Windows, an agent whose title mentions another one, such as Codex in "Compare Claude and Codex", now gets an apple with its own name on it.
- On Linux and Windows, a new apple no longer covers an error message that is still open.
- On macOS, text stops when you switch windows while it is typed into Kitty, Ghostty, Alacritty, or WezTerm. Before, the rest went to the other window.
- A failing process list no longer keeps OpenApple from finding a chat whose title names its agent.
- In Ghostty and WezTerm, an agent's tab no longer keeps a title such as "OpenApple x7k2p9" after an apple is given or asked for.
- OpenApple no longer reports a timeout when the computer was only slow for a moment, such as right after it starts.
- On macOS, switching windows or tabs in Terminal or iTerm2 while a message is being typed stops it, so the rest cannot land in another chat.

## 0.4.0 — 2026-12-31

- Explicit human approval, rejection, cancellation, and expiry with a bounded desktop queue.
- Transactional SQLite history and retry-safe request IDs; validated, backed-up legacy migration.
- Authenticated local bridge and private decision channel; named-recipient chat delivery on Hyprland, with MCP replies returned to their originating conversation.
- Restored cursor-following apple, click-to-feed crunch and particle burst, original canvas-only surface, three crunch sounds, automatic targeting and original tray menu.
- Scoped config updates with backups, dry-run, uninstall, precise interpreter registration, and diagnostics.
- Separated desktop/backend executable ownership and isolated Python bootstrap.
- Existing Python launchers load setup dependencies only when needed and provide an exact-interpreter repair command if a runtime dependency is missing.
- Legacy migration accepts older `task_summary`/`operator_feedback` records and numeric epoch timestamps alongside newer ledger formats, preserving historical text and original JSON backups.
- Desktop startup errors include the Python backend's actual diagnostic and are reported once.
- Separated lifecycle, automatic targeting, feed coordination, and platform delivery; stale/concurrent decisions are rejected before changing focus.
- Supported Electron release, pinned dependency resolution, real integration tests, CI, and artifact checks.
- Apples match the work by default, based on the chat's terminal title or the task description. The tray menu's **Apple** list says what each apple is for and pins one instead, and Up/Down changes the apple on the cursor. The badge names the apple, which takes its color.
- The message typed into the chat is now just "🍎 You get a Honeycrisp!". The MCP server tells agents how to react to it.
- Tab switches a manual apple between the agents running in the chosen terminal. Switching a generic feed that had already been matched to an agent no longer fails.
- Desktop errors use one non-blocking dialog, so a failure no longer freezes the tray or stacks further dialogs.
- The Windows delivery helper runs under the default PowerShell execution policy, which previously refused it.
- `npm run test:windows` checks delivery with real terminals, mouse, and keyboard input. All 15 checks pass on Windows 11.
- Windows typing uses one long-lived helper, so each step takes milliseconds instead of over a second. The helper and the macOS script recheck the target while typing and stop if another window takes focus.
- On Windows, agents are also recognized when the terminal title is a task summary; feeding no longer un-maximizes the terminal; the overlay takes keyboard focus, so Escape drops the apple instead of interrupting the agent; and the overlay no longer appears in the taskbar.
- Gemini CLI is supported: `openapple setup gemini`, automatic targeting, and delivery. OpenApple refuses to type while Gemini's title says it is waiting for an answer.
- OpenApple waits briefly before pressing Enter. Codex treated the fast typing as a paste and left the message unsent.
- Emoji and accented text in tasks no longer crash or corrupt the Windows backend or `openapple status`.
- `openapple setup` works when the npm package folder is read-only, downloads the desktop up front, and unpacks it on Windows systems without the Visual C++ runtime.
- A Kitty tab running a plain shell is never fed because another tab has an agent. Without Kitty remote control, a terminal with several tabs is not fed while its title is a shell's folder, `user@host`, or running command.
- With several agents in tabs of one terminal, a hand-fed apple names the agent whose tab is showing, not the one that was busy last.
- A shell or editor whose title merely mentions an agent, such as `~/claude-app` or `CLAUDE.md`, is no longer taken for one, and Claude working on something about Codex is no longer called Codex.
- On Hyprland, Escape drops the apple right away instead of reaching the agent, the screen no longer blurs while an apple is held, and the crunch stays on screen while the message is typed.
- An apple that appears while you are typing is no longer approved by your next Space or Enter.
- A chat that was renamed while the apple was held can be fed on the next click; it used to be refused every time.
- Failed deliveries and a crashed backend are reported on screen instead of only in the log.
- When an agent asks for an apple, its own window and tab come to the front. Agents need a restart after updating for this to work.
- On Windows, the keyboard returns to the chat after an apple is dropped or given, and taking focus from a console window no longer fails at times.
- Opening OpenApple while the last apple is still being eaten brings the next one instead of doing nothing.
- Launching OpenApple twice in quick succession no longer shows a startup error, and a double click on the tray cannot serve two apples.
- The label under the apple stays on screen near the edges, and long tasks in Chinese, Japanese, or emoji are no longer rejected as too large.
- A port conflict is reported in plain words, with the setting that changes the port.
- The Linux Electron check fails when the app exits early; it could previously end with a success code before finishing.
- Line endings are normalized to LF with `.gitattributes`, and CI runs the Electron check on a virtual X11 display.

Breaking changes: Python exposes `openapple-cli`; npm owns `openapple`. Manual typing now targets an explicitly identified agent terminal; MCP returns gifts directly with an invitation for the agent to react. The X11 and macOS delivery adapters are experimental, with native acceptance pending. `feed` submits a review instead of immediately awarding an apple. Setup no longer installs global agent instruction files. Malformed/inconsistent legacy data must be reconciled before migration.

- X11 delivery works on Debian and Ubuntu, whose older `xdotool` lacks a command it relied on; no longer drops the emoji in Kitty, Alacritty, Ghostty, or WezTerm; finds an agent by its process when the title is a task summary, when it is on another workspace or minimized, and when no window is focused; and keeps focus where it follows the mouse.
- The default terminals of XFCE, MATE, and GNOME are recognized.
- On Wayland desktops other than Hyprland, the apple no longer waits in the top-left corner until the mouse moves.
